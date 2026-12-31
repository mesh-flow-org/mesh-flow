import type { CredentialReader } from '@mesh-flow/gateway'
import { describe, expect } from 'vitest'
import { missingSiteSettings } from '../src/host/missing-site-settings.mts'
import { test } from '@mesh-flow/test-support'

/** A reader that holds only `values`. */
function readerWith(values: Readonly<Record<string, string>>): CredentialReader {
	return { get: async (name) => values[name] }
}

/** The sites of an app with Jira and Confluence on Cloud sites of their own. */
const sites = [{ url: 'https://example.atlassian.net' }, { url: 'https://example-wiki.atlassian.net' }]

describe('missingSiteSettings', () => {
	test('asks once for the Atlassian account the Cloud sites share', async ({ abortSignal }) => {
		// Act
		const missing = await missingSiteSettings(readerWith({}), sites, abortSignal)

		// Assert
		expect(missing.map(({ fix }) => fix)).toEqual([
			{ kind: 'credential', name: 'atlassian/cloud/email', example: 'bot@example.com' },
			{ kind: 'credential', name: 'atlassian/cloud/token' },
		])
	})

	test("asks for nothing once the Atlassian account's email and token are set", async ({ abortSignal }) => {
		// Arrange
		const credentials = readerWith({
			'atlassian/cloud/email': 'bot@example.com',
			'atlassian/cloud/token': 'cloud-token',
		})

		// Act
		const missing = await missingSiteSettings(credentials, sites, abortSignal)

		// Assert
		expect(missing).toEqual([])
	})

	test('asks for nothing for an app without Atlassian sites', async ({ abortSignal }) => {
		// Act
		const missing = await missingSiteSettings(readerWith({}), [], abortSignal)

		// Assert
		expect(missing).toEqual([])
	})
})
