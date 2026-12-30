import path from 'node:path'
import { openCredentialStore } from '@mesh-flow/gateway'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { connector } from '../src/host/connector.mts'

/** The key the test's credential store is sealed with: any 32 bytes. */
const testKey = Buffer.alloc(32, 1)

describe('the connector', () => {
	test('says the token is missing until it is set', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		const credentials = openCredentialStore(path.join(directory, 'credentials.json'), {
			where: 'test',
			read: async () => testKey,
		})
		const options = { directory, credentials, sites: [] }

		// Act
		const before = await connector.missingSettings?.(options, abortSignal)
		await credentials.set('github/token', 'a-token', abortSignal)
		const after = await connector.missingSettings?.(options, abortSignal)

		// Assert
		expect(before?.map(({ fix }) => fix)).toEqual([{ kind: 'credential', name: 'github/token' }])
		expect(after).toEqual([])
	})
})
