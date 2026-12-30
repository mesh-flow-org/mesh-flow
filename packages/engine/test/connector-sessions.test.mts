import { duration } from '@mesh-flow/duration'
import type { ConnectorSession } from '@mesh-flow/gateway'
import { describe, expect } from 'vitest'
import { connectorSessionsOf, type SessionConnector } from '../src/engine/connector-sessions.mts'
import { neverSettles, test } from '@mesh-flow/test-support'

/** A connector that signs in, with `session` to say whether it is signed in. */
function signingIn(name: string, session?: SessionConnector['session']): SessionConnector {
	return {
		name,
		package: `@team/${name}`,
		signIn: () => Promise.resolve(),
		...(session === undefined ? {} : { session }),
	}
}

/** A session check that never answers, whatever its abort signal does. */
function neverAnswers(): Promise<ConnectorSession> {
	return neverSettles()
}

describe('connectorSessionsOf', () => {
	test('lists each connector with its session, and leaves it out where the connector has none', async ({ abortSignal }) => {
		// Arrange
		const expiresAt = new Date('2026-12-23T18:00:00.000Z')
		const sessions = connectorSessionsOf([
			signingIn('cloud', () => Promise.resolve({ status: 'signed-in', expiresAt })),
			signingIn('wiki', () => Promise.resolve({ status: 'sign-in-needed' })),
			signingIn('tracker'),
			{ name: 'plain', package: 'plain' },
		])

		// Act
		const listed = await sessions.list(abortSignal)

		// Assert
		expect(listed).toEqual([
			{ name: 'cloud', package: '@team/cloud', signsIn: true, session: { status: 'signed-in', expiresAt: '2026-12-23T18:00:00.000Z' } },
			{ name: 'wiki', package: '@team/wiki', signsIn: true, session: { status: 'sign-in-needed' } },
			{ name: 'tracker', package: '@team/tracker', signsIn: true },
			{ name: 'plain', package: 'plain', signsIn: false },
		])
	})

	test('lists a session per site for a connector with sites, its own and those the app declares', async ({ abortSignal }) => {
		// Arrange
		const asked: (string | undefined)[] = []
		const forge: SessionConnector = {
			...signingIn('forge', (_abortSignal, site) => {
				asked.push(site?.url)
				return Promise.resolve({ status: site?.url === 'https://forge.example.com' ? 'signed-in' : 'sign-in-needed' })
			}),
			sites: [{ url: 'https://forge.example.com', clientId: 'forge-app' }],
		}
		const sessions = connectorSessionsOf([forge, signingIn('cloud', () => Promise.resolve({ status: 'signed-in' }))])
		const declared = [
			{ connector: 'forge', url: 'https://forge.example.org', clientId: 'team-app' },
			{ connector: 'forge', url: 'https://forge.example.com', clientId: 'forge-app' },
			{ connector: 'forge', url: 'https://tokens.example.com' },
			{ connector: 'tracker', url: 'https://tracker.example.com' },
		]

		// Act
		const listed = await sessions.list(abortSignal, declared)

		// Assert
		expect(listed).toEqual([
			{
				name: 'forge',
				package: '@team/forge',
				signsIn: true,
				sites: [
					{ url: 'https://forge.example.com', signsIn: true, session: { status: 'signed-in' } },
					{ url: 'https://forge.example.org', signsIn: true, session: { status: 'sign-in-needed' } },
					{ url: 'https://tokens.example.com', signsIn: false },
				],
			},
			{ name: 'cloud', package: '@team/cloud', signsIn: true, session: { status: 'signed-in' } },
		])
		expect(asked).toEqual(['https://forge.example.com', 'https://forge.example.org'])
	})

	test("leaves out a site of the connector's own the app doesn't declare, until it is signed in to", async ({ abortSignal }) => {
		// Arrange
		const ownSite = 'https://forge.example.com'
		const appSite = 'https://forge.example.org'
		const signedIn = new Set<string>()
		const forge: SessionConnector = {
			...signingIn('forge', (_abortSignal, site) =>
				Promise.resolve({ status: site !== undefined && signedIn.has(site.url) ? 'signed-in' : 'sign-in-needed' }),
			),
			sites: [{ url: ownSite, clientId: 'forge-app' }],
		}
		const sessions = connectorSessionsOf([forge])
		const declared = [{ connector: 'forge', url: appSite, clientId: 'team-app' }]

		// Act
		const unused = await sessions.list(abortSignal)
		const withTheApp = await sessions.list(abortSignal, declared)
		signedIn.add(ownSite)
		const afterSignIn = await sessions.list(abortSignal, declared)

		// Assert
		expect(unused).toEqual([{ name: 'forge', package: '@team/forge', signsIn: true }])
		expect(withTheApp[0]?.sites?.map(({ url }) => url)).toEqual([appSite])
		expect(afterSignIn[0]?.sites?.map(({ url }) => url)).toEqual([ownSite, appSite])
	})

	test("shows a site of the connector's own whose session can't be read, and asks it by the connector's client ID", async ({
		abortSignal,
	}) => {
		// Arrange
		const ownSite = { url: 'https://forge.example.com', clientId: 'forge-app' }
		const asked: unknown[] = []
		const forge: SessionConnector = {
			...signingIn('forge', (_abortSignal, site) => {
				asked.push(site)
				return Promise.reject(new Error('The credential store is locked.'))
			}),
			sites: [ownSite],
		}
		const sessions = connectorSessionsOf([forge])
		const declared = [{ connector: 'forge', url: ownSite.url, clientId: 'team-app' }]

		// Act
		const unused = await sessions.list(abortSignal)
		const withTheApp = await sessions.list(abortSignal, declared)

		// Assert
		expect(unused[0]?.sites).toEqual([
			{ url: ownSite.url, signsIn: true, session: { status: 'failed', reason: 'The credential store is locked.' } },
		])
		expect(withTheApp[0]?.sites).toEqual(unused[0]?.sites)
		expect(asked).toEqual([ownSite, ownSite])
	})

	test("says why a connector couldn't tell, and lists the others", async ({ abortSignal }) => {
		// Arrange
		const sessions = connectorSessionsOf(
			[
				signingIn('cloud', () => Promise.reject(new Error("Cloud isn't set up."))),
				signingIn('wiki', neverAnswers),
				signingIn('tracker', () => Promise.resolve({ status: 'signed-in' })),
			],
			duration.of('50ms'),
		)

		// Act
		const listed = await sessions.list(abortSignal)

		// Assert
		expect(listed.map(({ session }) => session)).toEqual([
			{ status: 'failed', reason: "Cloud isn't set up." },
			{ status: 'failed', reason: "wiki didn't say within 50ms whether it is signed in." },
			{ status: 'signed-in' },
		])
	})

	test('stops listing at once when aborted, though a connector never answers', async () => {
		// Arrange
		const sessions = connectorSessionsOf([signingIn('cloud', neverAnswers)], duration.of('1h'))
		const stop = new AbortController()

		// Act
		const listing = sessions.list(stop.signal)
		stop.abort(new Error('The reader went away.'))

		// Assert
		await expect(listing).rejects.toThrow('The reader went away.')
	})

	test('names the connector whose session may have changed, until the listener stops', () => {
		// Arrange
		const announced: (() => void)[] = []
		const cloud: SessionConnector = {
			...signingIn('cloud'),
			onSessionChange: (listener, listening) => {
				announced.push(() => {
					if (!listening.aborted) listener()
				})
			},
		}
		const sessions = connectorSessionsOf([cloud, signingIn('wiki')])
		const stop = new AbortController()
		const changed: string[] = []
		sessions.onChange((connector) => changed.push(connector), stop.signal)

		// Act
		for (const announce of announced) announce()
		stop.abort()
		for (const announce of announced) announce()

		// Assert
		expect(changed).toEqual(['cloud'])
	})
})
