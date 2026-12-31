import type { CredentialReader } from '@mesh-flow/gateway'
import { describe, expect } from 'vitest'
import { missingSiteSettings } from '../src/host/missing-site-settings.mts'
import { test } from '@mesh-flow/test-support'

/** A reader that holds only `values`. */
function readerWith(values: Readonly<Record<string, string>>): CredentialReader {
	return { get: async (name) => values[name] }
}

/** The sites of an app with Jira on Data Center and Confluence on two Cloud sites. */
const sites = [{ url: 'https://jira.example.com' }, { url: 'https://example.atlassian.net' }, { url: 'https://example-wiki.atlassian.net' }]

describe('missingSiteSettings', () => {
	test("asks for a Data Center site's token, and once for the Atlassian account of the Cloud sites", async ({ abortSignal }) => {
		// Act
		const missing = await missingSiteSettings(readerWith({}), sites, abortSignal)

		// Assert
		expect(missing.map(({ fix }) => fix)).toEqual([
			{ kind: 'credential', name: 'atlassian/jira.example.com/token' },
			{ kind: 'credential', name: 'atlassian/cloud/email', example: 'bot@example.com' },
			{ kind: 'credential', name: 'atlassian/cloud/token' },
		])
	})

	test('asks for nothing once every site is set', async ({ abortSignal }) => {
		// Arrange
		const credentials = readerWith({
			'atlassian/jira.example.com/token': 'jira-token',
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
