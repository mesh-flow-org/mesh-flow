import { describe, expect, test } from 'vitest'
import { patternRule } from '../src/docker-pattern.mts'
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

	test('takes ** and plain text as the end of a path at any depth', () => {
		// Arrange
		const text = '**.env\ndocs\n!**.md\n'
		const paths = ['prod.env', 'app/prod.env', 'app/prod.env.sample', 'docs/a.txt', 'docs/a.md']

		// Act
		const ignored = leftOut(text, paths)

		// Assert
		expect(ignored).toEqual(['prod.env', 'app/prod.env', 'docs/a.txt'])
	})

	test.each([
		{ text: '**/*.env\n!config\n', kept: ['config', 'config/a.txt'], ignored: ['config/prod.env'] },
		{ text: 'docs/**\n!docs\n', kept: ['docs'], ignored: ['docs/a.md'] },
		{ text: 'docs\n!docs/s\n', kept: ['docs/s', 'docs/s/a.md'], ignored: ['docs', 'docs/a.md'] },
		{ text: '*\n!src\n', kept: ['src', 'src/a/b.ts'], ignored: ['other', 'other/src'] },
	])('takes back a folder only when that itself was left out: $text', ({ text, kept, ignored }) => {
		// Arrange
		const paths = [...kept, ...ignored]

		// Act
		const actual = leftOut(text, paths)

		// Assert
		expect(actual).toEqual(ignored)
	})

	test('names each rule that is no pattern, with its line', () => {
		// Arrange
		const text = 'node_modules\n[a\n!\n'

		// Act
		const reading = parseDockerignore(text)

		// Assert
		expect(reading).toEqual({
			success: false,
			problems: [`line 2: [a isn't a pattern: ${patternRule}.`, 'line 3: ! takes nothing back: name a path after the !.'],
		})
	})
})
