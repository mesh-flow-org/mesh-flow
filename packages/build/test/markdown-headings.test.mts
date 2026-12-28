import { duration } from '@mesh-flow/duration'
import { settlesWithin, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { headingsOf, maxSectionLines } from '../src/mounts/markdown-headings.mts'
import { maxHeadingLength } from '../src/mounts/markdown-section.mts'

/** How long a stopped build may take to settle. */
const promptly = duration.of('1s')

/** How long the longest table that's still read may take, with room for a slow machine. */
const longestTableTime = duration.of('2s')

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

	test('reads a long text in sections, without taking code or HTML apart', async ({ abortSignal }) => {
		// Arrange
		const filler = 'A line of text.\n\n'.repeat(200)
		const markdown = `# Guide\n\n${filler}\`\`\`\n\n${filler}# code\n\n\`\`\`\n\n<!--\n\n${filler}# comment\n\n-->\n\n${filler}## Next\n`

		// Act
		const headings = await headingsOf(markdown, abortSignal)

		// Assert
		expect(headings).toEqual([
			{ line: 1, path: '# Guide' },
			{ line: markdown.split('\n').indexOf('## Next') + 1, path: '# Guide > ## Next' },
		])
	})

	test.for([
		// White space in a heading becomes one space, the no-break one too.
		['a line that only looks blank', `# Guide\n\n${'A line.\n'.repeat(200)}\nTitle\n\u00A0\n---\n`, 'Title '],
		['a very long line', `# Guide\n\n![image](data:image/png;base64,${'a'.repeat(1_000_000)})\n\n## Title\n`, 'Title'],
		['old Mac line breaks', `---\rname: guide\r---\r# Guide\r\r${'A line.\r'.repeat(200)}\`\`\`\r# code\r\`\`\`\r## Title\r`, 'Title'],
		['no blank lines', `# Guide\n${'- item\n'.repeat(400)}## Title\n`, 'Title'],
	] as const)('finds the heading after a long text with %s', async ([, markdown, title], { abortSignal }) => {
		// Act
		const headings = await headingsOf(markdown, abortSignal)

		// Assert
		expect(headings?.map((heading) => heading.path)).toEqual(['# Guide', `# Guide > ## ${title}`])
	})

	test('takes about as long per line for a long text with many lists as for a short one', async ({ abortSignal }) => {
		// Arrange
		const timeFor = async (entries: number) => {
			const start = performance.now()
			await headingsOf('### An entry\n\n- one\n- two\n\n'.repeat(entries), abortSignal)
			return performance.now() - start
		}

		// Act
		const short = await timeFor(1000)
		const long = await timeFor(10_000)
		const timesLonger = long / short

		// Assert
		// Parsed as a whole, ten times the text takes over eighty times as long.
		expect(timesLonger).toBeLessThan(30)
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

	test('gets through a very long table full of links promptly', async ({ abortSignal }) => {
		// Arrange
		const rows = '| [name](https://example.com/page) | text `code` |\n'.repeat(maxSectionLines - 1)
		const start = performance.now()

		// Act
		await headingsOf(rows, abortSignal)

		// Assert
		expect(performance.now() - start).toBeLessThan(longestTableTime.to('ms'))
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
