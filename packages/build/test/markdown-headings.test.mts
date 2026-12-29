import { duration } from '@mesh-flow/duration'
import { settlesWithin, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { headingsOf, maxSectionLines } from '../src/mounts/markdown-headings.mts'
import { maxHeadingLength } from '../src/mounts/markdown-section.mts'

/** How long a stopped build may take to settle. */
const promptly = duration.of('1s')

/** How many times each text is read: the fastest one counts, since a busy machine only ever makes a read slower. */
const reads = 3

/** About how many characters the short text of a comparison has. */
const shortLength = 10_000

/** How many times longer than the short text the long one is. */
const tenfold = 10

/** How long reading `markdown` takes at best, in milliseconds. */
async function fastestReadMs(markdown: string, abortSignal: AbortSignal): Promise<number> {
	const timesMs: number[] = []
	for (let read = 0; read < reads; read += 1) {
		const start = performance.now()
		await headingsOf(markdown, abortSignal)
		timesMs.push(performance.now() - start)
	}
	return Math.min(...timesMs)
}

/**
 * How many times longer ten times the text takes: about ten when each line costs the same, and about
 * a hundred when the time grows with the square of the text. About the same on a slow machine as on
 * a fast one, which a limit in seconds isn't.
 */
async function timesLongerForTenfold(part: string, abortSignal: AbortSignal): Promise<number> {
	const repeats = Math.floor(shortLength / part.length)
	const short = await fastestReadMs(part.repeat(repeats), abortSignal)
	const long = await fastestReadMs(part.repeat(repeats * tenfold), abortSignal)
	return long / short
}

/**
 * The most times longer a steady read may take. Quadratic ones measured sixty and up. A steady one
 * takes about ten, but a busy machine can interrupt every long read and no short one, which
 * measured up to forty.
 */
const steadyLimit = 50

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
		// Act
		const timesLonger = await timesLongerForTenfold('### An entry\n\n- one\n- two\n\n', abortSignal)

		// Assert
		expect(timesLonger).toBeLessThan(steadyLimit)
	})

	test('cuts a very long heading', async ({ abortSignal }) => {
		// Act
		const headings = await headingsOf(`# ${'a'.repeat(maxHeadingLength * 10)}`, abortSignal)

		// Assert
		expect(headings?.[0]?.path).toBe(`# ${'a'.repeat(maxHeadingLength)}…`)
	})

	test.for([
		['quotes', '>'],
		['lists', '- '],
	] as const)('gives up on Markdown with a hundred %s in each other', async ([, opening], { abortSignal }) => {
		// Act
		const headings = await headingsOf(`# Guide\n${opening.repeat(100)}`, abortSignal)

		// Assert
		expect(headings).toBeUndefined()
	})

	test.for([
		['emphasis', '*a_ '],
		['links', '[a]('],
		['a table', '| [x] | [ ] | text |\n'],
		['a table with links', '| [name](https://example.com/page) | text `code` |\n'],
	] as const)('takes about as long per character for a long text full of %s as for a short one', async ([, part], { abortSignal }) => {
		// Act
		const timesLonger = await timesLongerForTenfold(part, abortSignal)

		// Assert
		expect(timesLonger).toBeLessThan(steadyLimit)
	})

	test('reads the longest single block it takes, and gives up on a longer one', async ({ abortSignal }) => {
		// Arrange
		const row = '| [name](https://example.com/page) | text `code` |\n'

		// Act
		const longest = await headingsOf(row.repeat(maxSectionLines), abortSignal)
		const tooLong = await headingsOf(row.repeat(maxSectionLines + 1), abortSignal)

		// Assert
		expect([longest, tooLong]).toEqual([[], undefined])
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
