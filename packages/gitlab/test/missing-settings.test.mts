import path from 'node:path'
import { openCredentialStore } from '@mesh-flow/gateway'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { connector } from '../src/host/connector.mts'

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

	test("asks for no token for gitlab.com, which signs in with mesh-flow's own client ID, also where the app declares it", async ({
		abortSignal,
	}) => {
		// Arrange
		const directory = await temporaryDirectory()
		const credentials = openCredentialStore(path.join(directory, 'credentials.json'), {
			where: 'test',
			read: async () => testKey,
		})
		const declaringGitlabCom = [{ connector: 'gitlab', url: 'https://gitlab.com' }]

		// Act
		const missing = await connector.missingSettings?.({ directory, credentials, sites: [] }, abortSignal)
		const declared = await connector.missingSettings?.({ directory, credentials, sites: declaringGitlabCom }, abortSignal)

		// Assert
		expect(missing).toEqual([])
		expect(declared).toEqual([])
	})
})
