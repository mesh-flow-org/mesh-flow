import { describe, expect, test } from 'vitest'
import { credentialOf, firstPageOf, settingsPageOf } from '../../app/src/_shared/missing-settings.mts'
import type { MissingSetting } from '../../app/src/_shared/settings.mts'

/** A missing setting that `fix` sets. */
function missingFor(fix: MissingSetting['fix']): MissingSetting {
	return { message: 'Something is missing.', fix }
}

const providerKey = missingFor({ kind: 'provider-key', provider: 'anthropic' })
const credential = missingFor({ kind: 'credential', name: 'github/token' })
const connector = missingFor({ kind: 'connector', connector: 'jira' })
const connectorForTools = missingFor({ kind: 'connector-for-tools', tools: ['jira.issue'] })
const fromConnector = missingFor({ kind: 'other', connector: 'atlassian' })
const config = missingFor({ kind: 'other' })

describe('settingsPageOf', () => {
	test('sends keys and credentials to the credentials page', () => {
		// Act
		const pages = [providerKey, credential].map(settingsPageOf)

		// Assert
		expect(pages).toEqual(['credentials', 'credentials'])
	})

	test('sends connectors, and what a connector says it needs, to the connectors page', () => {
		// Act
		const pages = [connector, connectorForTools, fromConnector].map(settingsPageOf)

		// Assert
		expect(pages).toEqual(['connectors', 'connectors', 'connectors'])
	})

	test('sends a change to the config to the providers page', () => {
		// Act
		const page = settingsPageOf(config)

		// Assert
		expect(page).toBe('providers')
	})
})

describe('credentialOf', () => {
	test("names a provider's key and a credential, and nothing else", () => {
		// Act
		const names = [providerKey, credential, connector, config].map(credentialOf)

		// Assert
		expect(names).toEqual(['provider/anthropic', 'github/token', undefined, undefined])
	})
})

describe('firstPageOf', () => {
	test('picks the first page in the order, whatever order the settings come in', () => {
		// Act
		const page = firstPageOf([config, connector, credential])

		// Assert
		expect(page).toBe('credentials')
	})

	test('picks the connectors page before the providers page', () => {
		// Act
		const page = firstPageOf([config, fromConnector])

		// Assert
		expect(page).toBe('connectors')
	})

	test('picks the credentials page when nothing is missing', () => {
		// Act
		const page = firstPageOf([])

		// Assert
		expect(page).toBe('credentials')
	})
})
