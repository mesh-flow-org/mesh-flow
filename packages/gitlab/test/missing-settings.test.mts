import path from 'node:path'
import { openCredentialStore } from '@mesh-flow/gateway'
import { temporaryDirectory } from '@mesh-flow/test-support'
import { describe, expect, test } from 'vitest'
import { connector } from '../src/host/connector.mts'

const abortSignal = new AbortController().signal
/** The key the test's credential store is sealed with: any 32 bytes. */
const testKey = Buffer.alloc(32, 1)

describe('the connector', () => {
	test('says the token is missing until it is set', async () => {
		// Arrange
		const directory = await temporaryDirectory()
		const credentials = openCredentialStore(path.join(directory, 'credentials.json'), {
			where: 'test',
			read: async () => testKey,
		})
		const options = { directory, credentials }

		// Act
		const before = await connector.missingSettings?.(options, abortSignal)
		await credentials.set('gitlab/token', 'a-token', abortSignal)
		const after = await connector.missingSettings?.(options, abortSignal)

		// Assert
		expect(before?.map(({ fix }) => fix)).toEqual([{ kind: 'credential', name: 'gitlab/token' }])
		expect(after).toEqual([])
	})
})
