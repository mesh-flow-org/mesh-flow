import { describe, expect, test } from 'vitest'
import type { ListedProvider, MissingSetting } from '../../app/src/_shared/settings.mts'
import { shownCredentials } from '../../app/src/settings/shown-credentials.mts'

const anthropic: ListedProvider = { name: 'anthropic', kind: 'anthropic', hasKey: false }

const keyMessage = 'Provider anthropic offers model claude but has no API key.'
const missingKey: MissingSetting = { message: keyMessage, fix: { kind: 'provider-key', provider: 'anthropic' } }

describe('shownCredentials', () => {
	test('lists what the app still needs first, then the others by name', () => {
		// Arrange
		const missing: MissingSetting[] = [{ message: 'Set github/token.', fix: { kind: 'credential', name: 'github/token' } }]

		// Act
		const shown = shownCredentials(['webhook/opened', 'atlassian/cloud/email'], [anthropic], missing)

		// Assert
		expect(shown.map(({ name, needed }) => [name, needed])).toEqual([
			['github/token', true],
			['atlassian/cloud/email', false],
			['provider/anthropic', false],
			['webhook/opened', false],
		])
	})

	test('adds a row for a credential the app needs that is not stored, with the example it gave', () => {
		// Arrange
		const missing: MissingSetting[] = [
			{ message: 'Set atlassian/cloud/token.', fix: { kind: 'credential', name: 'atlassian/cloud/token', example: 'api-token' } },
		]

		// Act
		const [shown] = shownCredentials([], [], missing)

		// Assert
		expect(shown).toEqual({
			name: 'atlassian/cloud/token',
			stateText: 'not set',
			stored: false,
			settable: true,
			needed: true,
			neededBecause: 'Set atlassian/cloud/token.',
			example: 'api-token',
		})
	})

	test("can't set a needed key of a provider the page doesn't know", () => {
		// Arrange
		const missing: MissingSetting[] = [{ message: 'Set the key.', fix: { kind: 'provider-key', provider: 'spare' } }]

		// Act
		const [shown] = shownCredentials([], [], missing)

		// Assert
		expect(shown?.name).toBe('provider/spare')
		expect(shown?.settable).toBe(false)
	})

	test('says why a stored key is still needed, such as one set for another origin', () => {
		// Arrange
		const elsewhere = "Provider anthropic's key was set for https://old.example.com, but the config now sends it elsewhere."
		const missing: MissingSetting[] = [{ message: elsewhere, fix: { kind: 'provider-key', provider: 'anthropic' } }]

		// Act
		const [shown] = shownCredentials(['provider/anthropic'], [anthropic], missing)

		// Assert
		expect(shown?.stored).toBe(true)
		expect(shown?.needed).toBe(true)
		expect(shown?.neededBecause).toBe(elsewhere)
	})

	test('shows one row for a credential two settings need, with both reasons', () => {
		// Arrange
		const otherModel = 'Provider anthropic offers model claude-other but has no API key.'
		const missing: MissingSetting[] = [missingKey, { message: otherModel, fix: { kind: 'provider-key', provider: 'anthropic' } }]

		// Act
		const shown = shownCredentials([], [anthropic], missing)

		// Assert
		expect(shown).toHaveLength(1)
		expect(shown[0]?.neededBecause).toBe(`${keyMessage} ${otherModel}`)
	})

	test('needs nothing when nothing is missing', () => {
		// Act
		const shown = shownCredentials(['github/token'], [anthropic], [])

		// Assert
		expect(shown.every(({ needed, neededBecause }) => !needed && neededBecause === '')).toBe(true)
	})
})
