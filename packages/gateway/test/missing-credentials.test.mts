import { describe, expect } from 'vitest'
import type { CredentialReader } from '../src/credentials/credential-store.mts'
import { missingCredentials } from '../src/settings/missing-credentials.mts'
import { test } from '@mesh-flow/test-support'

/** A reader that holds only `values`. */
function readerWith(values: Readonly<Record<string, string>>): CredentialReader {
	return { get: async (name) => values[name] }
}

describe('missingCredentials', () => {
	test('names each credential that is not set, with its example', async ({ abortSignal }) => {
		// Arrange
		const credentials = readerWith({ 'forge/url': 'https://forge.example.com' })

		// Act
		const missing = await missingCredentials(
			credentials,
			[
				{ name: 'forge/url', example: 'https://forge.example.com' },
				{ name: 'forge/token' },
				{ name: 'jira/url', example: 'https://example.atlassian.net' },
			],
			abortSignal,
		)

		// Assert
		expect(missing).toEqual([
			{
				message: "forge/token isn't set. Set it with `mesh-flow credential set forge/token`.",
				fix: { kind: 'credential', name: 'forge/token' },
			},
			{
				message: "jira/url isn't set. Set it with `echo 'https://example.atlassian.net' | mesh-flow credential set jira/url`.",
				fix: { kind: 'credential', name: 'jira/url', example: 'https://example.atlassian.net' },
			},
		])
	})
})
