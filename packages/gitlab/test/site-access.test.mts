import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import {
	HostToolTransientError,
	keyFile,
	openCredentialStore,
	signInOf,
	type CredentialStore,
	type HostToolContext,
} from '@mesh-flow/gateway'
import { neverSettles, settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect, vi } from 'vitest'
import { sessionCredentialOf, type OauthSession } from '../src/host/oauth-session.mts'
import { refusedTokenError } from '../src/host/refused-token-error.mts'
import { siteAccess, tokenCredentialOf } from '../src/host/site-access.mts'
import { gitlabComClientId, gitlabComUrl } from '../src/site.mts'

/** The GitLab of the team's own that the tests' app connects to with a token. */
const companySite = 'https://gitlab.example.com'

/** A GitLab the tests' app connects to with a client ID, so it signs in. */
const signInSite = 'https://gitlab.example.org'

/** The client ID the app connects to {@link signInSite} with. */
const clientId = 'team-app'

/** The time the tests' clock says it is. */
const now = new Date('2026-12-30T12:00:00.000Z')

/** How long a call may take to stop once its signal aborts. */
const promptly = duration.of('1s')

/** A credential store in a fresh directory, holding `stored`. */
async function storeWith(stored: Record<string, string>, abortSignal: AbortSignal): Promise<CredentialStore> {
	const home = await temporaryDirectory()
	const credentials = openCredentialStore(path.join(home, 'credentials.json'), keyFile(path.join(home, 'store.key')))
	for (const [name, value] of Object.entries(stored)) await credentials.set(name, value, abortSignal)
	return credentials
}

/** A host call's context whose app connects to {@link companySite} and {@link signInSite}, reading `credentials`. */
function contextOf(credentials: CredentialStore, abortSignal: AbortSignal): HostToolContext {
	return {
		abortSignal,
		runId: 'run-1',
		credentials,
		sites: [
			{ connector: 'gitlab', url: companySite },
			{ connector: 'gitlab', url: signInSite, clientId },
		],
		log: () => undefined,
	}
}

/** A session of {@link signInSite} that runs out at `expiresAt`, as the credential store keeps it. */
function keptSession(expiresAt: string): string {
	const session: OauthSession = { accessToken: 'access-0', refreshToken: 'refresh-0', expiresAt, clientId }
	return JSON.stringify(session)
}

/** A time before {@link now}, when a session ran out. */
const before = '2026-12-30T11:00:00.000Z'

/** A time in the minute after {@link now}, so a session that runs out then is renewed. */
const soon = '2026-12-30T12:00:30.000Z'

/** A time well after {@link now}, so a session that runs out then isn't renewed yet. */
const later = '2026-12-30T13:00:00.000Z'

/** A token endpoint that answers each renewal with the next tokens, counting them. */
function renewingGitlab() {
	let renewals = 0
	const fetch = vi.fn<typeof globalThis.fetch>(() => {
		renewals++
		return Promise.resolve(
			Response.json({ access_token: `access-${String(renewals)}`, refresh_token: `refresh-${String(renewals)}`, expires_in: 7200 }),
		)
	})
	return { fetch }
}

describe('siteAccess', () => {
	test("takes the token of the site the call names, which the app connects to, in one way of writing the site's URL", async ({
		abortSignal,
	}) => {
		// Arrange
		const credentials = await storeWith(
			{ 'gitlab/gitlab.example.com/token': 'glpat-1', 'gitlab/gitlab.example.net/token': 'glpat-2' },
			abortSignal,
		)

		// Act
		const site = await siteAccess()(contextOf(credentials, abortSignal), 'https://GitLab.example.com/')

		// Assert
		expect(site).toEqual({ url: companySite, token: 'glpat-1', signedIn: false })
	})

	test("reaches gitlab.com with the session of mesh-flow's own client ID, never with a token, whatever the app declares", async ({
		abortSignal,
	}) => {
		// Arrange
		const session: OauthSession = { accessToken: 'access-public', expiresAt: later, clientId: gitlabComClientId }
		const credentials = await storeWith(
			{ 'gitlab/gitlab.com/token': 'glpat-2', [sessionCredentialOf(gitlabComUrl)]: JSON.stringify(session) },
			abortSignal,
		)
		const declaringGitlabCom: HostToolContext = {
			...contextOf(credentials, abortSignal),
			sites: [{ connector: 'gitlab', url: gitlabComUrl, clientId: 'team-app' }],
		}

		// Act
		const undeclared = await siteAccess({ now: () => now })(contextOf(credentials, abortSignal), gitlabComUrl)
		const declared = await siteAccess({ now: () => now })(declaringGitlabCom, gitlabComUrl)

		// Assert
		expect(undeclared).toEqual({ url: gitlabComUrl, token: 'access-public', signedIn: true })
		expect(declared).toEqual({ url: gitlabComUrl, token: 'access-public', signedIn: true })
	})

	test('asks for a sign-in to gitlab.com when there is no session, though a token is set', async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({ 'gitlab/gitlab.com/token': 'glpat-2' }, abortSignal)

		// Act
		const read = siteAccess()(contextOf(credentials, abortSignal), gitlabComUrl)

		// Assert
		await expect(read).rejects.toThrow('mesh-flow login gitlab https://gitlab.com')
	})

	test("refuses a site the app doesn't declare, before any token is read", async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({ 'gitlab/gitlab.example.com/token': 'glpat-1' }, abortSignal)

		// Act
		const read = siteAccess()(contextOf(credentials, abortSignal), 'https://gitlab.example.net')

		// Assert
		await expect(read).rejects.toThrow("The app doesn't declare https://gitlab.example.net for gitlab")
	})

	test("says how to set the site's token when there is none", async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({ 'gitlab/gitlab.example.net/token': 'glpat-2' }, abortSignal)

		// Act
		const read = siteAccess()(contextOf(credentials, abortSignal), companySite)

		// Assert
		await expect(read).rejects.toThrow('mesh-flow credential set gitlab/gitlab.example.com/token')
	})

	test('uses the session of the sign-in for a site with a client ID, and never its token', async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith(
			{ [sessionCredentialOf(signInSite)]: keptSession(later), [tokenCredentialOf(signInSite)]: 'glpat-3' },
			abortSignal,
		)
		const { fetch } = renewingGitlab()

		// Act
		const site = await siteAccess({ credentials, fetch, now: () => now })(contextOf(credentials, abortSignal), signInSite)

		// Assert
		expect(site).toEqual({ url: signInSite, token: 'access-0', signedIn: true })
		expect(fetch).not.toHaveBeenCalled()
	})

	test('asks for a sign-in to the site when it has no session, so the run waits for one', async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({}, abortSignal)

		// Act
		const error: unknown = await siteAccess({ credentials })(contextOf(credentials, abortSignal), signInSite).catch(
			(caught: unknown) => caught,
		)

		// Assert
		expect(signInOf(error)).toEqual({ connector: 'gitlab', site: signInSite })
		expect(String(error)).toContain(`mesh-flow login gitlab ${signInSite}`)
	})

	test('renews a session about to run out once for calls at the same time, and keeps the new one', async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({ [sessionCredentialOf(signInSite)]: keptSession(soon) }, abortSignal)
		const { fetch } = renewingGitlab()
		const read = siteAccess({ credentials, fetch, now: () => now })
		const context = contextOf(credentials, abortSignal)

		// Act
		const sites = await Promise.all([read(context, signInSite), read(context, signInSite)])
		const kept = await credentials.get(sessionCredentialOf(signInSite), abortSignal)

		// Assert
		expect(sites.map(({ token }) => token)).toEqual(['access-1', 'access-1'])
		expect(fetch).toHaveBeenCalledOnce()
		expect(fetch.mock.calls[0]?.[1]?.body).toBe(`grant_type=refresh_token&refresh_token=refresh-0&client_id=${clientId}`)
		expect(JSON.parse(kept ?? '{}')).toEqual({
			accessToken: 'access-1',
			refreshToken: 'refresh-1',
			expiresAt: '2026-12-30T14:00:00.000Z',
			clientId,
		})
	})

	test('asks for a sign-in once GitLab refuses to renew the session, and no other renewal kept one', async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({ [sessionCredentialOf(signInSite)]: keptSession(before) }, abortSignal)
		const fetch = vi.fn<typeof globalThis.fetch>(() =>
			Promise.resolve(Response.json({ error: 'invalid_grant', error_description: 'The refresh token is revoked.' }, { status: 400 })),
		)

		// Act
		const read = siteAccess({ credentials, fetch, now: () => now, otherRenewalWithin: duration.of('100ms') })
		const error: unknown = await read(contextOf(credentials, abortSignal), signInSite).catch((caught: unknown) => caught)

		// Assert
		expect(signInOf(error)).toEqual({ connector: 'gitlab', site: signInSite })
		expect(String(error)).toContain('invalid_grant: The refresh token is revoked.')
	})

	test('stops waiting for a renewal GitLab never answers once the call aborts', async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({ [sessionCredentialOf(signInSite)]: keptSession(before) }, abortSignal)
		const fetch = vi.fn<typeof globalThis.fetch>(() => neverSettles())
		const call = new AbortController()

		// Act
		const reading = siteAccess({ credentials, fetch, now: () => now })(contextOf(credentials, call.signal), signInSite)
		await vi.waitFor(() => {
			expect(fetch).toHaveBeenCalled()
		})
		call.abort(new Error('The run stopped.'))

		// Assert
		await expect(settlesWithin(reading, promptly)).rejects.toThrow('The run stopped.')
	})

	test('asks for a sign-in when the session kept is of another client ID, such as before the app changed it', async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({ [sessionCredentialOf(signInSite)]: keptSession(later) }, abortSignal)
		const context = { ...contextOf(credentials, abortSignal), sites: [{ connector: 'gitlab', url: signInSite, clientId: 'another-app' }] }

		// Act
		const error: unknown = await siteAccess({ credentials })(context, signInSite).catch((caught: unknown) => caught)

		// Assert
		expect(signInOf(error)).toEqual({ connector: 'gitlab', site: signInSite })
	})

	test('takes the session another process renewed meanwhile when GitLab refuses the spent refresh token', async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({ [sessionCredentialOf(signInSite)]: keptSession(soon) }, abortSignal)
		const spent = new Set<string>()
		let renewals = 0
		const fetch = vi.fn<typeof globalThis.fetch>((_input, init) => {
			const refreshToken = new URLSearchParams(typeof init?.body === 'string' ? init.body : '').get('refresh_token') ?? ''
			if (spent.has(refreshToken)) return Promise.resolve(Response.json({ error: 'invalid_grant' }, { status: 400 }))
			spent.add(refreshToken)
			renewals++
			return Promise.resolve(
				Response.json({ access_token: `access-${String(renewals)}`, refresh_token: `refresh-${String(renewals)}`, expires_in: 7200 }),
			)
		})
		const processes = [siteAccess({ credentials, fetch, now: () => now }), siteAccess({ credentials, fetch, now: () => now })]
		const context = contextOf(credentials, abortSignal)

		// Act
		const sites = await Promise.all(processes.map((read) => read(context, signInSite)))
		const kept = await credentials.get(sessionCredentialOf(signInSite), abortSignal)

		// Assert
		expect(sites.map(({ token }) => token)).toEqual(['access-1', 'access-1'])
		expect(fetch).toHaveBeenCalledTimes(2)
		expect(JSON.parse(kept ?? '{}')).toMatchObject({ accessToken: 'access-1', refreshToken: 'refresh-1' })
	})

	test.for([
		['rate limits it', 429],
		['is unavailable', 503],
		['timed out', 408],
	] as const)(
		'lets a call try again later, rather than ask for a sign-in, when GitLab %s on a renewal',
		async ([_why, status], { abortSignal }) => {
			// Arrange
			const credentials = await storeWith({ [sessionCredentialOf(signInSite)]: keptSession(before) }, abortSignal)
			const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(Response.json({ message: 'Try again later.' }, { status })))

			// Act
			const error: unknown = await siteAccess({ credentials, fetch, now: () => now })(
				contextOf(credentials, abortSignal),
				signInSite,
			).catch((caught: unknown) => caught)

			// Assert
			expect(error).toBeInstanceOf(HostToolTransientError)
			expect(signInOf(error)).toBeUndefined()
		},
	)

	test('keeps the renewed session when the call that started the renewal stopped waiting for it', async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({ [sessionCredentialOf(signInSite)]: keptSession(before) }, abortSignal)
		const { promise: answered, resolve: answer } = Promise.withResolvers<Response>()
		const fetch = vi.fn<typeof globalThis.fetch>(() => answered)
		const call = new AbortController()
		const reading = siteAccess({ credentials, fetch, now: () => now })(contextOf(credentials, call.signal), signInSite)
		reading.catch(() => undefined)
		await vi.waitFor(() => {
			expect(fetch).toHaveBeenCalled()
		})

		// Act
		call.abort(new Error('The run stopped.'))
		answer(Response.json({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 7200 }))
		await expect(reading).rejects.toThrow('The run stopped.')

		// Assert
		await vi.waitFor(async () => {
			expect(JSON.parse((await credentials.get(sessionCredentialOf(signInSite), abortSignal)) ?? '{}')).toMatchObject({
				accessToken: 'access-1',
			})
		})
	})

	test('gives up on a renewal GitLab never answers after its time limit, whoever waits', async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({ [sessionCredentialOf(signInSite)]: keptSession(before) }, abortSignal)
		// As fetch does: it answers nothing, until its signal aborts.
		const fetch = vi.fn<typeof globalThis.fetch>(
			(_input, init) =>
				new Promise<Response>((_resolve, reject) => {
					init?.signal?.addEventListener('abort', () => {
						reject(new Error('The renewal was stopped.'))
					})
				}),
		)
		const renewWithin = duration.of('50ms')

		// Act
		const reading = siteAccess({ credentials, fetch, now: () => now, renewWithin })(contextOf(credentials, abortSignal), signInSite)

		// Assert
		await expect(settlesWithin(reading, promptly)).rejects.toThrow("didn't answer the renewal")
	})

	test('keeps a session a sign-in kept while the renewal was on its way, and still hands out the renewed one', async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({ [sessionCredentialOf(signInSite)]: keptSession(before) }, abortSignal)
		const signedInMeanwhile: OauthSession = { accessToken: 'access-signed-in', refreshToken: 'refresh-signed-in', clientId }
		const fetch = vi.fn<typeof globalThis.fetch>(async () => {
			await credentials.set(sessionCredentialOf(signInSite), JSON.stringify(signedInMeanwhile), abortSignal)
			return Response.json({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 7200 })
		})

		// Act
		const site = await siteAccess({ credentials, fetch, now: () => now })(contextOf(credentials, abortSignal), signInSite)
		const kept = await credentials.get(sessionCredentialOf(signInSite), abortSignal)

		// Assert
		expect(site.token).toBe('access-1')
		expect(JSON.parse(kept ?? '{}')).toEqual(signedInMeanwhile)
	})
})

describe('refusedTokenError', () => {
	test('lets the call go again when a renewal on its way ended the token it sent, else asks for a sign-in', async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({}, abortSignal)
		const context = contextOf(credentials, abortSignal)
		const used = { url: signInSite, token: 'access-0', signedIn: true }
		const renewedMeanwhile = () => Promise.resolve({ ...used, token: 'access-1' })
		const sameAsSent = () => Promise.resolve(used)

		// Act
		const afterRenewal = await refusedTokenError(renewedMeanwhile, context, used)
		const ended = await refusedTokenError(sameAsSent, context, used)
		const ofToken = await refusedTokenError(sameAsSent, context, { ...used, signedIn: false })

		// Assert
		expect(afterRenewal).toBeInstanceOf(HostToolTransientError)
		expect(signInOf(ended)).toEqual({ connector: 'gitlab', site: signInSite })
		expect(ofToken).toBeUndefined()
	})
})

describe('tokenCredentialOf', () => {
	test.for([
		['https://gitlab.example.com', 'gitlab/gitlab.example.com/token'],
		['https://example.com:8443/gitlab', 'gitlab/example.com_8443/-/gitlab/token'],
		['https://example.com/gitlab', 'gitlab/example.com/-/gitlab/token'],
	] as const)('names the token of %s after its host and path', ([site, name]) => {
		// Act
		const credential = tokenCredentialOf(site)

		// Assert
		expect(credential).toBe(name)
	})
})
