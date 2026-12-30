import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { runOnGateway, testGateway } from '@mesh-flow/connector-test-support'
import { keyFile, openCredentialStore } from '@mesh-flow/gateway'
import { temporaryDirectory } from '@mesh-flow/test-support'
import { describe, expect, test } from 'vitest'
import { connect } from '../src/connection.mts'
import { gitlabHostTools } from '../src/host/connector.mts'
import { deviceSignIn } from '../src/host/device-sign-in.mts'
import { fakeGitlab } from './support/fake-gitlab.mts'

/** The client ID the app connects to the fake GitLab with, so it signs in. */
const clientId = 'team-app'

/** The access token the fake GitLab hands out once the user approved. */
const accessToken = 'access-approved'

/** How long the test's sign-in may take. */
const signInWithin = duration.of('5s')

/** The URL a request goes to. */
function requestUrl(input: Parameters<typeof fetch>[0]): string {
	if (typeof input === 'string') return input
	return input instanceof URL ? input.href : input.url
}

/** `fetch`, with GitLab's OAuth endpoints answered as a user who approves at once would have them. */
const approvingFetch: typeof fetch = (input, init) => {
	const { pathname } = new URL(requestUrl(input))
	if (pathname === '/oauth/authorize_device')
		return Promise.resolve(
			Response.json({
				device_code: 'device-1',
				user_code: 'ABCD-EFGH',
				verification_uri: 'https://gitlab.example.com/oauth/device',
				expires_in: 300,
			}),
		)
	if (pathname === '/oauth/token') return Promise.resolve(Response.json({ access_token: accessToken, expires_in: 7200 }))
	return fetch(input, init)
}

describe('signing in to a GitLab the app connects to with a client ID', () => {
	test('waits for the sign-in a call needs, signs in with the device flow, and calls again with the session', async () => {
		// Arrange
		const api = await fakeGitlab()
		api.project('team/api')
		const companyGitlab = connect(api.url, { clientId })
		const home = await temporaryDirectory()
		const credentials = openCredentialStore(path.join(home, 'credentials.json'), keyFile(path.join(home, 'store.key')))
		const tools = gitlabHostTools({ directory: path.join(home, 'clones'), credentials, fetch: approvingFetch })
		const gateway = await testGateway(tools, {})
		const signedIn: (string | undefined)[] = []

		// Act
		const run = await runOnGateway(gateway, () => companyGitlab.searchRepositories({ query: 'api' }), {
			signIn: async (target) => {
				signedIn.push(target.site)
				await deviceSignIn(
					{ site: { url: target.site ?? '', clientId }, credentials, show: () => undefined, abortSignal: signInWithin.toAbortSignal() },
					{ fetch: approvingFetch, wait: () => Promise.resolve() },
				)
			},
		})
		const found = await run.result

		// Assert
		expect(found.repositories.map(({ repository }) => repository)).toEqual(['team/api'])
		expect(signedIn).toEqual([companyGitlab.url])
		expect([...api.tokens]).toEqual([accessToken])
	})
})
