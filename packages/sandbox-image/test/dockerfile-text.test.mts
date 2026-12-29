import { describe, expect, test } from 'vitest'
import { dockerfileLines, joinContinuations, textIn } from '../src/dockerfile-text.mts'

describe('textIn', () => {
	test('is the text of a range, as written, also over several lines', () => {
		// Arrange
		const lines = dockerfileLines('ENV A="x \\\r\n  y" B=2')

		// Act
		const texts = [
			textIn(lines, { start: { line: 0, character: 6 }, end: { line: 0, character: 9 } }),
			textIn(lines, { start: { line: 0, character: 6 }, end: { line: 1, character: 4 } }),
		]

		// Assert
		expect(texts).toEqual(['"x ', '"x \\\n  y"'])
	})
})

describe('joinContinuations', () => {
	test('joins continued lines, leaving out blank and comment lines between them', () => {
		// Arrange
		const text = ['apt-get install \\', '', '\t# a tool for downloads', '  curl \\', '  wget'].join('\n')

		// Act
		const joined = joinContinuations(text)

		// Assert
		expect(joined).toBe('apt-get install   curl   wget')
	})

	test('stops at the first line that is not continued', () => {
		// Arrange
		const text = 'echo one\necho two'

		// Act
		const joined = joinContinuations(text)

		// Assert
		expect(joined).toBe('echo one')
	})
})
