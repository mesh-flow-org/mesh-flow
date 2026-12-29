import { describe, expect, test } from 'vitest'
import { dockerfileValueProblem, expandDockerfileValue } from '../src/dockerfile-value.mts'

describe('expandDockerfileValue', () => {
	test('replaces $NAME and ${NAME}, with nothing for one that is not set, and keeps an escaped $', () => {
		// Act
		const expanded = expandDockerfileValue('${HOME}/bin:$PATH:$MISSING:\\$LITERAL', { HOME: '/root', PATH: '/usr/bin' })

		// Assert
		expect(expanded).toBe('/root/bin:/usr/bin::$LITERAL')
	})

	test('keeps what single quotes hold, expands in double quotes, and takes the quotes and escapes out', () => {
		// Arrange
		const variables = { NAME: 'world' }
		const values = [`'$NAME'`, '"$NAME and \\$NAME"', 'a\\ b', '"a\\b"', `"it's"`, `'say "hi"'`]

		// Act
		const expanded = values.map((value) => expandDockerfileValue(value, variables))

		// Assert
		expect(expanded).toEqual(['$NAME', 'world and $NAME', 'a b', 'a\\b', "it's", 'say "hi"'])
	})

	test('takes letters of any alphabet in a name, and leaves out a backslash at the very end', () => {
		// Act
		const expanded = ['$é', 'a\\'].map((value) => expandDockerfileValue(value, { é: 'accent' }))

		// Assert
		expect(expanded).toEqual(['accent', 'a'])
	})

	test('takes a default for a variable that is not set or empty, and an alternative for one that is', () => {
		// Arrange
		const variables = { SET: 'yes', EMPTY: '' }

		// Act
		const expanded = ['${SET:-no}', '${EMPTY:-no}', '${MISSING:-no}', '${SET:+on}', '${EMPTY:+on}'].map((value) =>
			expandDockerfileValue(value, variables),
		)

		// Assert
		expect(expanded).toEqual(['yes', 'no', 'no', 'on', ''])
	})

	test('tells one that is empty from one that is not set without a :, and expands what stands in the word', () => {
		// Arrange
		const variables = { SET: 'yes', EMPTY: '' }

		// Act
		const expanded = ['${EMPTY-no}', '${MISSING-no}', '${EMPTY+on}', '${MISSING+on}', '${MISSING:-${SET}/$SET}', "${MISSING:-'a } b'}"].map(
			(value) => expandDockerfileValue(value, variables),
		)

		// Assert
		expect(expanded).toEqual(['', 'no', 'on', '', 'yes/yes', 'a } b'])
	})
})

describe('dockerfileValueProblem', () => {
	test('names what a build would leave as text or read otherwise than Docker', () => {
		// Arrange
		const values = ['${VERSION%%.*}', '${NAME:?missing}', '${NAME', '${NAME:-word', '"open', 'cost$$']

		// Act
		const problems = values.map(dockerfileValueProblem)

		// Assert
		expect(problems).toEqual([
			expect.stringContaining('nothing else in braces'),
			expect.stringContaining('nothing else in braces'),
			expect.stringContaining('nothing else in braces'),
			'a ${ has no } that ends it.',
			'a " isn\'t closed.',
			'$$ means nothing in a build: write \\$ for a dollar sign.',
		])
	})

	test('takes a dollar sign that starts no variable as itself', () => {
		// Act
		const problems = ['a$', '$/b', '\\$$NAME', "'$$'"].map(dockerfileValueProblem)

		// Assert
		expect(problems).toEqual([undefined, undefined, undefined, undefined])
	})
})
