import path from 'node:path'
import { openCredentialStore } from '@mesh-flow/gateway'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { connector, gitlabConnectorHost } from '../src/host/connector.mts'

/** The key the test's credential store is sealed with: any 32 bytes. */
const testKey = Buffer.alloc(32, 1)

describe('the connector', () => {
	test('says the token of each GitLab the app connects to without a client ID is missing until it is set', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		const credentials = openCredentialStore(path.join(directory, 'credentials.json'), {
			where: 'test',
			read: async () => testKey,
		})
		const options = {
			directory,
			credentials,
			sites: [
				{ url: 'https://gitlab.example.com' },
				{ url: 'https://example.com:8443/gitlab' },
				{ url: 'https://gitlab.example.org', clientId: 'team-app' },
			],
		}

		// Act
		const before = await connector.missingSettings?.(options, abortSignal)
		await credentials.set('gitlab/gitlab.example.com/token', 'a-token', abortSignal)
		const after = await connector.missingSettings?.(options, abortSignal)

		// Assert
		expect(before?.map(({ fix }) => fix)).toEqual([
			{ kind: 'credential', name: 'gitlab/gitlab.example.com/token' },
			{ kind: 'credential', name: 'gitlab/example.com_8443/-/gitlab/token' },
		])
		expect(after?.map(({ fix }) => fix)).toEqual([{ kind: 'credential', name: 'gitlab/example.com_8443/-/gitlab/token' }])
	})

	test("asks for gitlab.com's token for an app that uses GitLab and connects to no GitLab of its own, so it uses gitlab.public", async ({
		abortSignal,
	}) => {
		// Arrange
		const directory = await temporaryDirectory()
		const credentials = openCredentialStore(path.join(directory, 'credentials.json'), {
			where: 'test',
			read: async () => testKey,
		})

		// Act
		const missing = await connector.missingSettings?.({ directory, credentials, sites: [] }, abortSignal)

		// Assert
		expect(missing?.map(({ fix }) => fix)).toEqual([{ kind: 'credential', name: 'gitlab/gitlab.com/token' }])
	})

	test("asks for no token for gitlab.public once gitlab.com signs in with the connector's own client ID", async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		const credentials = openCredentialStore(path.join(directory, 'credentials.json'), {
			where: 'test',
			read: async () => testKey,
		})
		const signingIn = gitlabConnectorHost({ gitlabComClientId: 'mesh-flow-app' })

		// Act
		const missing = await signingIn.missingSettings?.({ directory, credentials, sites: [] }, abortSignal)

		// Assert
		expect(missing).toEqual([])
	})
})
