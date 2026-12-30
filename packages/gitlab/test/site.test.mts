import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { keyFile, openCredentialStore, signInOf, type CredentialStore, type HostToolContext } from '@mesh-flow/gateway'
import { neverSettles, settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect, vi } from 'vitest'
import { sessionCredentialOf, type OauthSession } from '../src/host/oauth-session.mts'
import { siteAccess, tokenCredentialOf } from '../src/host/site.mts'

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

/** The session `credentials` keep for `site`, as JSON. */
function keptSession(session: OauthSession): string {
	return JSON.stringify(session)
}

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
		const credentials = await storeWith({ 'gitlab/gitlab.example.com/token': 'glpat-1', 'gitlab/gitlab.com/token': 'glpat-2' }, abortSignal)

		// Act
		const site = await siteAccess()(contextOf(credentials, abortSignal), 'https://GitLab.example.com/')

		// Assert
		expect(site).toEqual({ url: companySite, token: 'glpat-1', signedIn: false })
	})

	test('reaches gitlab.com without the app declaring it, with a token while it has no client ID', async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({ 'gitlab/gitlab.com/token': 'glpat-2' }, abortSignal)

		// Act
		const site = await siteAccess({ gitlabComClientId: undefined })(contextOf(credentials, abortSignal), 'https://gitlab.com')

		// Assert
		expect(site).toEqual({ url: 'https://gitlab.com', token: 'glpat-2', signedIn: false })
	})

	test("refuses a site the app doesn't connect to, before any token is read", async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({ 'gitlab/gitlab.example.com/token': 'glpat-1' }, abortSignal)

		// Act
		const read = siteAccess()(contextOf(credentials, abortSignal), 'https://gitlab.example.net')

		// Assert
		await expect(read).rejects.toThrow("The app doesn't connect to https://gitlab.example.net with gitlab")
	})

	test("says how to set the site's token when there is none", async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({ 'gitlab/gitlab.com/token': 'glpat-2' }, abortSignal)

		// Act
		const read = siteAccess()(contextOf(credentials, abortSignal), companySite)

		// Assert
		await expect(read).rejects.toThrow('mesh-flow credential set gitlab/gitlab.example.com/token')
	})

	test('uses the session of the sign-in for a site with a client ID, and never its token', async ({ abortSignal }) => {
		// Arrange
		const session = { accessToken: 'access-0', refreshToken: 'refresh-0', expiresAt: '2026-12-30T13:00:00.000Z' }
		const credentials = await storeWith(
			{ [sessionCredentialOf(signInSite)]: keptSession(session), [tokenCredentialOf(signInSite)]: 'glpat-3' },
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
		const session = { accessToken: 'access-0', refreshToken: 'refresh-0', expiresAt: '2026-12-30T12:00:30.000Z' }
		const credentials = await storeWith({ [sessionCredentialOf(signInSite)]: keptSession(session) }, abortSignal)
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
		expect(JSON.parse(kept ?? '{}')).toEqual({ accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: '2026-12-30T14:00:00.000Z' })
	})

	test('asks for a sign-in once GitLab refuses to renew the session', async ({ abortSignal }) => {
		// Arrange
		const session = { accessToken: 'access-0', refreshToken: 'refresh-0', expiresAt: '2026-12-30T11:00:00.000Z' }
		const credentials = await storeWith({ [sessionCredentialOf(signInSite)]: keptSession(session) }, abortSignal)
		const fetch = vi.fn<typeof globalThis.fetch>(() =>
			Promise.resolve(Response.json({ error: 'invalid_grant', error_description: 'The refresh token is revoked.' }, { status: 400 })),
		)

		// Act
		const error: unknown = await siteAccess({ credentials, fetch, now: () => now })(contextOf(credentials, abortSignal), signInSite).catch(
			(caught: unknown) => caught,
		)

		// Assert
		expect(signInOf(error)).toEqual({ connector: 'gitlab', site: signInSite })
		expect(String(error)).toContain('invalid_grant: The refresh token is revoked.')
	})

	test('stops waiting for a renewal GitLab never answers once the call aborts', async ({ abortSignal }) => {
		// Arrange
		const session = { accessToken: 'access-0', refreshToken: 'refresh-0', expiresAt: '2026-12-30T11:00:00.000Z' }
		const credentials = await storeWith({ [sessionCredentialOf(signInSite)]: keptSession(session) }, abortSignal)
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
})

describe('tokenCredentialOf', () => {
	test.for([
		['https://gitlab.example.com', 'gitlab/gitlab.example.com/token'],
		['https://example.com:8443/gitlab', 'gitlab/example.com_8443/gitlab/token'],
	] as const)('names the token of %s after its host and path', ([site, name]) => {
		// Act
		const credential = tokenCredentialOf(site)

		// Assert
		expect(credential).toBe(name)
	})
})
