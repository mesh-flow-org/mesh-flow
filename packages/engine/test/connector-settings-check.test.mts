import { describe, expect, test, vi } from 'vitest'
import type { LoadedConnector } from '../src/connectors/load-connectors.mts'
import { connectorSettingsOf } from '../src/engine/connector-settings-check.mts'

const abortSignal = new AbortController().signal

describe('connectorSettingsOf', () => {
	test('asks each connector the app reaches a site of for the settings of its own sites only', async () => {
		// Arrange
		const forgeSettings = vi.fn<NonNullable<LoadedConnector['missingSettings']>>(() => Promise.resolve([]))
		const unusedSettings = vi.fn<NonNullable<LoadedConnector['missingSettings']>>(() => Promise.resolve([]))
		const check = connectorSettingsOf([
			{ package: '@example/forge', name: 'forge', tools: [], missingSettings: forgeSettings },
			{ package: '@example/unused', name: 'unused', tools: [], missingSettings: unusedSettings },
		])

		// Act
		await check(
			{
				tools: [],
				registries: [],
				sites: [
					{ connector: 'forge', url: 'https://forge.example.com' },
					{ connector: 'other', url: 'https://other.example.com' },
				],
			},
			abortSignal,
		)

		// Assert
		expect(forgeSettings).toHaveBeenCalledWith([{ url: 'https://forge.example.com' }], abortSignal)
		expect(unusedSettings).not.toHaveBeenCalled()
	})
})
