import path from 'node:path'
import { duration, type Duration } from '@mesh-flow/duration'
import { keyFile, openCredentialStore, type CredentialStore, type SignInPrompt } from '@mesh-flow/gateway'
import { neverSettles, settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect, vi } from 'vitest'
import { deviceSignIn } from '../src/host/device-sign-in.mts'
import { sessionCredentialOf } from '../src/host/oauth-session.mts'

/** The GitLab the tests sign in to. */
const site = 'https://gitlab.example.com'

/** The client ID the app connects to {@link site} with. */
const clientId = 'team-app'

/** The time the tests' clock says it is. */
const now = new Date('2026-12-30T12:00:00.000Z')

/** How long a sign-in may take to stop once its signal aborts. */
const promptly = duration.of('1s')

/** What GitLab answers when a sign-in starts. */
const started = {
	device_code: 'device-1',
	user_code: 'ABCD-EFGH',
	verification_uri: `${site}/oauth/device`,
	verification_uri_complete: `${site}/oauth/device?user_code=ABCD-EFGH`,
	expires_in: 300,
	interval: 5,
}

/** A credential store in a fresh directory. */
async function emptyStore(): Promise<CredentialStore> {
	const home = await temporaryDirectory()
	return openCredentialStore(path.join(home, 'credentials.json'), keyFile(path.join(home, 'store.key')))
}

/** The URL a request goes to. */
function requestUrl(input: Parameters<typeof fetch>[0]): string {
	if (typeof input === 'string') return input
	return input instanceof URL ? input.href : input.url
}

/** A GitLab whose token endpoint answers `polls` in turn, after it started the sign-in. */
function gitlabAnswering(...polls: Response[]) {
	const fetch = vi.fn<typeof globalThis.fetch>((input) => {
		if (requestUrl(input).endsWith('/oauth/authorize_device')) return Promise.resolve(Response.json(started))
		return Promise.resolve(polls.shift() ?? Response.json({ error: 'authorization_pending' }, { status: 400 }))
	})
	return { fetch }
}

describe('deviceSignIn', () => {
	test('shows where to approve, looks as often as GitLab allows, and keeps the session once approved', async ({ abortSignal }) => {
		// Arrange
		const credentials = await emptyStore()
		const { fetch } = gitlabAnswering(
			Response.json({ error: 'authorization_pending' }, { status: 400 }),
			Response.json({ error: 'slow_down' }, { status: 400 }),
			Response.json({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 7200 }),
		)
		const waits: Duration[] = []
		const shown: SignInPrompt[] = []

		// Act
		await deviceSignIn(
			{
				site: { url: site, clientId },
				credentials,
				show: (prompt) => {
					shown.push(prompt)
				},
				abortSignal,
			},
			{
				fetch,
				now: () => now,
				wait: (time) => {
					waits.push(time)
					return Promise.resolve()
				},
			},
		)
		const kept = await credentials.get(sessionCredentialOf(site), abortSignal)

		// Assert
		expect(shown).toEqual([{ url: started.verification_uri_complete, code: 'ABCD-EFGH', expiresAt: new Date('2026-12-30T12:05:00.000Z') }])
		expect(waits.map((time) => time.to('s'))).toEqual([5, 5, 10])
		expect(fetch.mock.calls[0]?.[1]?.body).toBe(`client_id=${clientId}&scope=api`)
		expect(JSON.parse(kept ?? '{}')).toEqual({
			accessToken: 'access-1',
			refreshToken: 'refresh-1',
			expiresAt: '2026-12-30T14:00:00.000Z',
			clientId,
		})
	})

	test('looks again when GitLab could not answer a look, as the code still holds', async ({ abortSignal }) => {
		// Arrange
		const credentials = await emptyStore()
		const { fetch } = gitlabAnswering(
			Response.json({ message: 'Service Unavailable' }, { status: 503 }),
			Response.json({ access_token: 'access-1', expires_in: 7200 }),
		)

		// Act
		await deviceSignIn(
			{ site: { url: site, clientId }, credentials, show: () => undefined, abortSignal },
			{ fetch, now: () => now, wait: () => Promise.resolve() },
		)
		const kept = await credentials.get(sessionCredentialOf(site), abortSignal)

		// Assert
		expect(JSON.parse(kept ?? '{}')).toMatchObject({ accessToken: 'access-1' })
	})

	test('says the sign-in ran out when GitLab says its code expired', async ({ abortSignal }) => {
		// Arrange
		const { fetch } = gitlabAnswering(Response.json({ error: 'expired_token' }, { status: 400 }))

		// Act
		const signingIn = deviceSignIn(
			{ site: { url: site, clientId }, credentials: await emptyStore(), show: () => undefined, abortSignal },
			{ fetch, now: () => now, wait: () => Promise.resolve() },
		)

		// Assert
		await expect(signingIn).rejects.toThrow(`The sign-in to GitLab at ${site} ran out before it was approved.`)
	})

	test('stops looking once the code ran out by the clock, without asking GitLab again', async ({ abortSignal }) => {
		// Arrange
		const { fetch } = gitlabAnswering()
		const afterTheCode = duration.of('10m').after(now)
		const clock = vi.fn<() => Date>().mockReturnValueOnce(now).mockReturnValue(afterTheCode)

		// Act
		const signingIn = deviceSignIn(
			{ site: { url: site, clientId }, credentials: await emptyStore(), show: () => undefined, abortSignal },
			{ fetch, now: clock, wait: () => Promise.resolve() },
		)

		// Assert
		await expect(signingIn).rejects.toThrow('ran out before it was approved')
		expect(fetch).toHaveBeenCalledOnce()
	})

	test('stops a look GitLab never answers once the code ran out', async ({ abortSignal }) => {
		// Arrange
		const fetch = vi.fn<typeof globalThis.fetch>((input, init) => {
			if (requestUrl(input).endsWith('/oauth/authorize_device')) return Promise.resolve(Response.json({ ...started, expires_in: 1 }))
			// As fetch does: it answers nothing, until its signal aborts.
			return new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener('abort', () => {
					reject(new Error('The look was stopped.'))
				})
			})
		})

		// Act
		const signingIn = deviceSignIn(
			{ site: { url: site, clientId }, credentials: await emptyStore(), show: () => undefined, abortSignal },
			{ fetch, wait: () => Promise.resolve() },
		)

		// Assert
		await expect(settlesWithin(signingIn, duration.of('3s'))).rejects.toThrow('ran out before it was approved')
	})

	test('says so when the user denied the sign-in', async ({ abortSignal }) => {
		// Arrange
		const { fetch } = gitlabAnswering(Response.json({ error: 'access_denied' }, { status: 400 }))

		// Act
		const signingIn = deviceSignIn(
			{ site: { url: site, clientId }, credentials: await emptyStore(), show: () => undefined, abortSignal },
			{ fetch, now: () => now, wait: () => Promise.resolve() },
		)

		// Assert
		await expect(signingIn).rejects.toThrow(`The sign-in to GitLab at ${site} was denied.`)
	})

	test('refuses to sign in to a site without a client ID, and says to set a token instead', async ({ abortSignal }) => {
		// Arrange
		const { fetch } = gitlabAnswering()

		// Act
		const signingIn = deviceSignIn({ site: { url: site }, credentials: await emptyStore(), show: () => undefined, abortSignal }, { fetch })

		// Assert
		await expect(signingIn).rejects.toThrow('no client ID to sign in with')
		expect(fetch).not.toHaveBeenCalled()
	})

	test('stops waiting for an approval that never comes once its signal aborts', async () => {
		// Arrange
		const { fetch } = gitlabAnswering()
		const stop = new AbortController()

		// Act
		const signingIn = deviceSignIn(
			{ site: { url: site, clientId }, credentials: await emptyStore(), show: () => undefined, abortSignal: stop.signal },
			{ fetch, now: () => now, wait: () => neverSettles() },
		)
		await vi.waitFor(() => {
			expect(fetch).toHaveBeenCalled()
		})
		stop.abort(new Error('Stopped waiting for the sign-in.'))

		// Assert
		await expect(settlesWithin(signingIn, promptly)).rejects.toThrow('Stopped waiting for the sign-in.')
	})
})
