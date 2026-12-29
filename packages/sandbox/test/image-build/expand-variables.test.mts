import { describe, expect, test } from 'vitest'
import { expandVariables } from '../../src/image-build/expand-variables.mts'

describe('expandVariables', () => {
	test('replaces $NAME and ${NAME}, with nothing for one that is not set, and keeps an escaped $', () => {
		// Act
		const expanded = expandVariables('${HOME}/bin:$PATH:$MISSING:\\$LITERAL', { HOME: '/root', PATH: '/usr/bin' })

		// Assert
		expect(expanded).toBe('/root/bin:/usr/bin::$LITERAL')
	})

	test('keeps what single quotes hold, expands in double quotes, and takes the quotes and escapes out', () => {
		// Arrange
		const variables = { NAME: 'world' }
		const values = [`'$NAME'`, '"$NAME and \\$NAME"', 'a\\ b', '"a\\b"', `"it's"`, `'say "hi"'`]

		// Act
		const expanded = values.map((value) => expandVariables(value, variables))

		// Assert
		expect(expanded).toEqual(['$NAME', 'world and $NAME', 'a b', 'a\\b', "it's", 'say "hi"'])
	})

	test('takes a default for a variable that is not set or empty, and an alternative for one that is', () => {
		// Arrange
		const variables = { SET: 'yes', EMPTY: '' }

		// Act
		const expanded = ['${SET:-no}', '${EMPTY:-no}', '${MISSING:-no}', '${SET:+on}', '${EMPTY:+on}'].map((value) =>
			expandVariables(value, variables),
		)

		// Assert
		expect(expanded).toEqual(['yes', 'no', 'no', 'on', ''])
	})
})
