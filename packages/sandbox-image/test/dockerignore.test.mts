import { describe, expect, test } from 'vitest'
import { parseDockerignore } from '../src/dockerignore.mts'

/** The paths of `paths` that the `.dockerignore` text `text` leaves out. */
function leftOut(text: string, paths: readonly string[]): readonly string[] {
	const reading = parseDockerignore(text)
	if (!reading.success) throw new Error(reading.problems.join('\n'))
	return paths.filter(reading.dockerignore.leavesOut)
}

describe('parseDockerignore', () => {
	test('leaves out what a rule matches and what is in it, in the case it is written in', () => {
		// Arrange
		const text = '\uFEFFbuild/\r\n# a comment\r\n\r\n /a(b)\r\nc++\r\n'
		const paths = ['build', 'build/out.js', 'Build/out.js', 'a(b)/f.txt', 'ab', 'c++', 'c']

		// Act
		const ignored = leftOut(text, paths)

		// Assert
		expect(ignored).toEqual(['build', 'build/out.js', 'a(b)/f.txt', 'c++'])
	})

	test('goes by the last rule that matches, so an exception takes back only what is named in its own case', () => {
		// Arrange
		const text = '*.md\n!readme.md\ndocs\n!docs/guide\ndocs/guide/draft.md\n'
		const paths = ['README.md', 'readme.md', 'docs/a.txt', 'docs/guide/b.txt', 'docs/guide/draft.md']

		// Act
		const ignored = leftOut(text, paths)

		// Assert
		expect(ignored).toEqual(['README.md', 'docs/a.txt', 'docs/guide/draft.md'])
	})

	test('names each rule that is no pattern, with its line', () => {
		// Arrange
		const text = 'node_modules\n[a\n!\n'

		// Act
		const reading = parseDockerignore(text)

		// Assert
		expect(reading).toEqual({
			success: false,
			problems: [".dockerignore, line 2: [a isn't a pattern.", ".dockerignore, line 3: ! isn't a pattern."],
		})
	})
})
