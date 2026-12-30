import path from 'node:path'
import { keyFile, openCredentialStore, signInOf, type CredentialStore, type HostToolContext } from '@mesh-flow/gateway'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect, vi } from 'vitest'
import { z } from 'zod'
import { gitlabApi } from '../src/host/api.mts'
import { gitlabConnectorHost } from '../src/host/connector.mts'
import { sessionCredentialOf } from '../src/host/oauth-session.mts'

/** A GitLab the tests' app connects to with a client ID, so it signs in. */
const site = 'https://gitlab.example.org'

/** The client ID the app connects to {@link site} with. */
const clientId = 'team-app'

/** The access token of a session the tests keep. */
const accessToken = 'access-1'

/** The refresh token of a session the tests keep. */
const refreshToken = 'refresh-1'

/** The time the tests' clock says it is. */
const now = new Date('2026-12-30T12:00:00.000Z')

/** A credential store in a fresh directory, holding `stored`. */
async function storeWith(stored: Record<string, string>, abortSignal: AbortSignal): Promise<CredentialStore> {
	const home = await temporaryDirectory()
	const credentials = openCredentialStore(path.join(home, 'credentials.json'), keyFile(path.join(home, 'store.key')))
	for (const [name, value] of Object.entries(stored)) await credentials.set(name, value, abortSignal)
	return credentials
}

/** A GitLab that takes no token. */
function refusingFetch(): Promise<Response> {
	return Promise.resolve(Response.json({ message: '401 Unauthorized' }, { status: 401 }))
}

describe('the GitLab sign-in', () => {
	test('reaches gitlab.com with its own client ID, which signs in there', () => {
		// Act
		const withClientId = gitlabConnectorHost({ gitlabComClientId: 'mesh-flow-app' }).sites
		const without = gitlabConnectorHost({ gitlabComClientId: undefined }).sites

		// Assert
		expect(withClientId).toEqual([{ url: 'https://gitlab.com', clientId: 'mesh-flow-app' }])
		expect(without).toEqual([{ url: 'https://gitlab.com' }])
	})

	test('says whether each site is signed in, by the session kept for it', async ({ abortSignal }) => {
		// Arrange
		const [renewingSite, lastingSite, endedSite, unknownSite] = [
			'https://renews.example.org',
			'https://lasts.example.org',
			'https://ended.example.org',
			'https://none.example.org',
		]
		const ranOut = '2026-12-30T11:00:00.000Z'
		const lastsUntil = '2026-12-30T13:00:00.000Z'
		const credentials = await storeWith(
			{
				[sessionCredentialOf(renewingSite)]: JSON.stringify({ accessToken, refreshToken, expiresAt: ranOut, clientId }),
				[sessionCredentialOf(lastingSite)]: JSON.stringify({ accessToken, expiresAt: lastsUntil, clientId }),
				[sessionCredentialOf(endedSite)]: JSON.stringify({ accessToken, expiresAt: ranOut, clientId }),
			},
			abortSignal,
		)
		const { session } = gitlabConnectorHost({ now: () => now })
		if (session === undefined) throw new Error('The connector has no session check.')
		const options = { directory: await temporaryDirectory(), credentials }

		// Act
		const sessions = await Promise.all(
			[renewingSite, lastingSite, endedSite, unknownSite].map((url) => session(options, abortSignal, { url, clientId })),
		)

		// Assert
		expect(sessions).toEqual([
			{ status: 'signed-in' },
			{ status: 'signed-in', expiresAt: new Date(lastsUntil) },
			{ status: 'sign-in-needed' },
			{ status: 'sign-in-needed' },
		])
	})

	test('asks for a sign-in when GitLab no longer takes the session of a call', async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({ [sessionCredentialOf(site)]: JSON.stringify({ accessToken: 'revoked', clientId }) }, abortSignal)
		const context: HostToolContext = {
			abortSignal,
			runId: 'run-1',
			credentials,
			sites: [{ connector: 'gitlab', url: site, clientId }],
			log: () => undefined,
		}

		// Act
		const client = await gitlabApi({ fetch: refusingFetch, credentials })(context, site)
		const error: unknown = await client.request('GET', '/user', z.unknown()).catch((caught: unknown) => caught)

		// Assert
		expect(signInOf(error)).toEqual({ connector: 'gitlab', site })
	})

	test('sends a call again with the renewed session when a renewal on the way ended the token it sent', async ({ abortSignal }) => {
		// Arrange
		const credentials = await storeWith({ [sessionCredentialOf(site)]: JSON.stringify({ accessToken: 'ended', clientId }) }, abortSignal)
		const context: HostToolContext = {
			abortSignal,
			runId: 'run-1',
			credentials,
			sites: [{ connector: 'gitlab', url: site, clientId }],
			log: () => undefined,
		}
		const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
			const authorization = new Headers(init?.headers).get('authorization')
			if (authorization === `Bearer ${accessToken}`) return Response.json({ username: 'reviewer' })
			await credentials.set(sessionCredentialOf(site), JSON.stringify({ accessToken, clientId }), abortSignal)
			return refusingFetch()
		})

		// Act
		const client = await gitlabApi({ fetch, credentials })(context, site)
		const user = await client.request('GET', '/user', z.object({ username: z.string() }))

		// Assert
		expect(user).toEqual({ username: 'reviewer' })
		expect(fetch).toHaveBeenCalledTimes(2)
	})
})
