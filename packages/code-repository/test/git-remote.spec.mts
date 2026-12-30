import { duration } from '@mesh-flow/duration'
import type { HostToolContext } from '@mesh-flow/gateway'
import { settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { refusingRemote } from '@mesh-flow/test-support/local-remote'
import { describe, expect } from 'vitest'
import { gitRemote } from '../src/host/git-remote.mts'

/** How long git may take to make the clone and reach the remote: on a Windows runner, a few processes in a row take seconds. */
const reachesRemoteWithin = duration.of('15s')

describe('gitRemote', () => {
	test('calls the code host "the code host" in a refusal when the connector gives no name', async ({ abortSignal }) => {
		// Arrange
		const remote = await refusingRemote()
		const host = gitRemote({
			directory: await temporaryDirectory(),
			remoteUrl: () => `${remote}/team/app.git`,
			cloneSegments: (repository) => repository.split('/'),
			credentialEnvironment: () => Promise.resolve({}),
		})

		// Act
		const fetching = host.fetchBundle('team/app', 'fix/1', toolContext(abortSignal))

		// Assert
		await expect(settlesWithin(fetching, reachesRemoteWithin)).rejects.toThrow(
			"The code host refused access to team/app with the token. Check that the token can read it, that team/app is the repository's path on the code host, and that the address of the code host is right. `git ",
		)
	})
})

/** A host tool context with nothing in its credential store. */
function toolContext(abortSignal: AbortSignal): HostToolContext {
	return {
		abortSignal,
		runId: 'run-1',
		sites: [],
		log: () => undefined,
		credentials: {
			get: () => Promise.resolve(undefined),
		},
	}
}
