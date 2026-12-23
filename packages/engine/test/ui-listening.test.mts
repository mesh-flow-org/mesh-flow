import { describe, expect, test } from 'vitest'
import { defaultUiPort, uiListening } from '../src/cli/ui-command.mts'

describe('uiListening', () => {
	test.each([
		{ source: 'nothing', given: {}, configured: {}, expected: { port: defaultUiPort, strictPort: false } },
		{ source: "the app's config", given: {}, configured: { port: 4900, strictPort: true }, expected: { port: 4900, strictPort: true } },
		{
			source: 'the command line over the config',
			given: { port: 5000, strictPort: false },
			configured: { port: 4900, strictPort: true },
			expected: { port: 5000, strictPort: false },
		},
		{
			source: 'each setting on its own',
			given: { strictPort: true },
			configured: { port: 4900 },
			expected: { port: 4900, strictPort: true },
		},
	])('listens where $source says', ({ given, configured, expected }) => {
		// Arrange: the settings in the table

		// Act
		const listening = uiListening(given, configured)

		// Assert
		expect(listening).toEqual(expected)
	})
})
