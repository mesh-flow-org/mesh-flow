import { duration } from '@mesh-flow/duration'
import type { HostToolContext } from '@mesh-flow/gateway'
import { settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { neverAnsweringProgram, refusingRemote } from '@mesh-flow/test-support/local-remote'
import { describe, expect, onTestFinished, vi } from 'vitest'
import { gitRemote } from '../src/host/git-remote.mts'
import { tokenCredential, urlCredential } from '../src/host/site.mts'
import { testToken } from './support/test-run.mts'

/** How long git may take to make the clone and reach the remote: on a Windows runner, a few processes in a row take seconds. */
const reachesRemoteWithin = duration.of('15s')

describe('gitRemote', () => {
	test("fails at once when GitLab refuses the token, saying what to check, even with an editor's GIT_ASKPASS set", async ({
		abortSignal,
	}) => {
		// Arrange
		vi.stubEnv('GIT_ASKPASS', await neverAnsweringProgram())
		onTestFinished(() => {
			vi.unstubAllEnvs()
		})
		const site = await refusingRemote()
		const host = gitRemote({ directory: await temporaryDirectory() })

		// Act
		const fetching = host.fetchBundle('team/api', 'fix/1', siteContext(site, abortSignal))

		// Assert
		await expect(settlesWithin(fetching, reachesRemoteWithin)).rejects.toThrow(
			"GitLab refused access to team/api with the token. Check that the token can read it, that team/api is the repository's path on GitLab, and that the address of GitLab is right. `git ",
		)
	})
})

/** A host tool context whose credential store has the GitLab at `site` and the test token. */
function siteContext(site: string, abortSignal: AbortSignal): HostToolContext {
	const credentials: Readonly<Record<string, string>> = { [urlCredential]: site, [tokenCredential]: testToken }
	return {
		abortSignal,
		runId: 'run-1',
		log: () => undefined,
		credentials: {
			get: (name) => Promise.resolve(Object.hasOwn(credentials, name) ? credentials[name] : undefined),
		},
	}
}
