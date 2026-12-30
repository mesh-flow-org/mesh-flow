import { duration } from '@mesh-flow/duration'
import { signInOf, type HostToolContext } from '@mesh-flow/gateway'
import { settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { neverAnsweringProgram, refusingRemote } from '@mesh-flow/test-support/local-remote'
import { describe, expect, onTestFinished, vi } from 'vitest'
import { gitRemotes } from '../src/host/git-remote.mts'
import { sessionCredentialOf } from '../src/host/oauth-session.mts'
import { tokenCredentialOf } from '../src/host/site-access.mts'
import { gitlabConnector } from '../src/site.mts'
import { testToken } from './support/test-run.mts'

/** How long git may take to make the clone and reach the remote: on a Windows runner, a few processes in a row take seconds. */
const reachesRemoteWithin = duration.of('15s')

describe('gitRemotes', () => {
	test("fails at once when GitLab refuses the token, saying what to check, even with an editor's GIT_ASKPASS set", async ({
		abortSignal,
	}) => {
		// Arrange
		vi.stubEnv('GIT_ASKPASS', await neverAnsweringProgram())
		onTestFinished(() => {
			vi.unstubAllEnvs()
		})
		const site = await refusingRemote()
		const context = siteContext(site, abortSignal)
		const host = gitRemotes({ directory: await temporaryDirectory() })(site, context)

		// Act
		const fetching = host.fetchBundle('team/api', 'fix/1', context)

		// Assert
		await expect(settlesWithin(fetching, reachesRemoteWithin)).rejects.toThrow(
			`GitLab at ${site} refused access to team/api with the token. Check that the token can read it, that team/api is the repository's path on GitLab at ${site}, and that the address of GitLab at ${site} is right. \`git `,
		)
	})

	test('asks for a sign-in when GitLab refuses the session of a site the app signs in to', async ({ abortSignal }) => {
		// Arrange
		const site = await refusingRemote()
		const clientId = 'team-app'
		const session = JSON.stringify({ accessToken: 'revoked', clientId })
		const context = {
			...siteContext(site, abortSignal, { [sessionCredentialOf(site)]: session }),
			sites: [{ connector: gitlabConnector, url: site, clientId }],
		}
		const host = gitRemotes({ directory: await temporaryDirectory() })(site, context)

		// Act
		const error: unknown = await settlesWithin(host.fetchBundle('team/api', 'fix/1', context), reachesRemoteWithin).catch(
			(caught: unknown) => caught,
		)

		// Assert
		expect(signInOf(error)).toEqual({ connector: gitlabConnector, site })
	})
})

/** A host tool context of an app that declares the GitLab at `site`, whose credential store has the test token for it, and `stored`. */
function siteContext(site: string, abortSignal: AbortSignal, stored: Readonly<Record<string, string>> = {}): HostToolContext {
	const credentials: Readonly<Record<string, string>> = { [tokenCredentialOf(site)]: testToken, ...stored }
	return {
		abortSignal,
		runId: 'run-1',
		sites: [{ connector: gitlabConnector, url: site }],
		log: () => undefined,
		credentials: {
			get: (name) => Promise.resolve(Object.hasOwn(credentials, name) ? credentials[name] : undefined),
		},
	}
}
