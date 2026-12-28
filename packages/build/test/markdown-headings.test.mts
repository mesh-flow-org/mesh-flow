import { duration } from '@mesh-flow/duration'
import { settlesWithin, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { headingsOf, maxHeadingLength } from '../src/mounts/markdown-headings.mts'

/** How long a stopped build may take to settle. */
const promptly = duration.of('1s')

describe('headingsOf', () => {
	test('gives each heading with the ones above it, and none from code or front matter', async ({ abortSignal }) => {
		// Arrange
		const markdown = [
			'---',
			'title: Guide',
			'---',
			'# Guide',
			'',
			'Setup',
			'-----',
			'',
			'```',
			'# not a heading',
			'```',
			'### Deep ###',
			'## Next',
		].join('\n')

		// Act
		const headings = await headingsOf(markdown, abortSignal)

		// Assert
		expect(headings).toEqual([
			{ line: 4, path: '# Guide' },
			{ line: 6, path: '# Guide > ## Setup' },
			{ line: 12, path: '# Guide > ## Setup > ### Deep' },
			{ line: 13, path: '# Guide > ## Next' },
		])
	})

	test.for([
		['a byte order mark', '\uFEFF# Guide\n'],
		['quotes and lists', '# Guide\n\n> # Quoted\n\n- ## Listed\n'],
		['long rules', `# Guide\n\n${'-'.repeat(200)}\n\n${'*'.repeat(200)}\n`],
		['Windows line breaks', '# Guide\r\n\r\nText.\r\n'],
	] as const)('finds the one heading of Markdown with %s', async ([, markdown], { abortSignal }) => {
		// Act
		const headings = await headingsOf(markdown, abortSignal)

		// Assert
		expect(headings).toEqual([{ line: 1, path: '# Guide' }])
	})

	test('cuts a very long heading', async ({ abortSignal }) => {
		// Act
		const headings = await headingsOf(`# ${'a'.repeat(maxHeadingLength * 10)}`, abortSignal)

		// Assert
		expect(headings?.[0]?.path).toBe(`# ${'a'.repeat(maxHeadingLength)}…`)
	})

	test('gives up on Markdown with a hundred quotes in each other', async ({ abortSignal }) => {
		// Act
		const headings = await headingsOf(`# Guide\n${'>'.repeat(100)}`, abortSignal)

		// Assert
		expect(headings).toBeUndefined()
	})

	test.for([
		['emphasis', '*a_ '],
		['links', '[a]('],
		['a table', '| [x] | [ ] | text |\n'],
		['nested quotes', '>'],
		['nested lists', '- '],
	] as const)('gets through Markdown full of %s promptly', async ([, part], { abortSignal }) => {
		// Arrange
		const markdown = part.repeat(Math.floor(100_000 / part.length))
		const start = performance.now()

		// Act
		await headingsOf(markdown, abortSignal)

		// Assert
		expect(performance.now() - start).toBeLessThan(promptly.to('ms'))
	})

	test('stops once aborted', async () => {
		// Arrange
		// Slow to parse: a second or more.
		const markdown = '- a\n\nb\n\n'.repeat(4000)
		const controller = new AbortController()

		// Act
		const reading = headingsOf(markdown, controller.signal)
		controller.abort(new Error('Stopped.'))

		// Assert
		await expect(settlesWithin(reading, promptly)).rejects.toThrow(/aborted/u)
	})
})
