import { parse, postprocess, preprocess } from 'micromark'
import { cutLine } from './cut-line.mts'
import { takingTurns } from './turns.mts'

/** A heading in a Markdown text. */
interface Heading {
	/** From 1. */
	readonly line: number
	/** 1 for `#`, 2 for `##`. */
	readonly depth: number
	readonly text: string
}

/** The headings a line falls under, outermost first, such as `# Guide > ## Setup`, or nothing above the first heading. */
export type HeadingFinder = (line: number) => string | undefined

/**
 * The most characters of Markdown whose headings are read. With many short lists or headings, the
 * time that takes grows with the square of the length: tens of seconds at this limit, far more above it.
 */
export const maxMarkdownLength = 100_000

/**
 * A line that opens a hundred quotes or lists in each other: the one line whose own parsing takes
 * seconds, which nothing can interrupt. A rule of a hundred spaced dashes matches too, and costs the
 * file its headings.
 */
const deeplyNested = /^(?:[ \t]*(?:>|(?:[*+-]|\d{1,9}[.)])[ \t])){100}/mu

/**
 * Leaves what's inside a paragraph unread, such as links and emphasis: headings don't need it, and it
 * takes quadratic time in one step that can't be interrupted.
 */
const blocksOnly = {
	disable: {
		null: [
			'attention',
			'autolink',
			'characterEscape',
			'characterReference',
			'codeText',
			'hardBreakEscape',
			'htmlText',
			'labelEnd',
			'labelStartImage',
			'labelStartLink',
		],
	},
}

/** Splits a text after each line break, and keeps the breaks. */
const lineEnd = /(?<=\r\n|\n|\r(?!\n))/u

/** The front matter a Markdown file may start with. As Markdown, its last line would be a heading. */
const frontMatter = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?=\r?\n|$)/u

/** What holds text of its own: a heading in a quote or a list says nothing about the text after it. */
const containers = new Set(['blockQuote', 'listOrdered', 'listUnordered'])

const finders = new Map<string, HeadingFinder>()

/**
 * The headings of a mounted Markdown file, read once per run: parsing takes nearly all the time of a
 * search. A mount's path holds a hash of its content, so what's kept never goes stale. A search
 * that's aborted while it reads them keeps nothing, so searches at the same time may each read them.
 */
export async function mountedHeadings(file: string, markdown: string, abortSignal: AbortSignal): Promise<HeadingFinder> {
	const known = finders.get(file)
	if (known !== undefined) return known
	const finder = await headingFinder(markdown, abortSignal)
	finders.set(file, finder)
	return finder
}

async function headingFinder(markdown: string, abortSignal: AbortSignal): Promise<HeadingFinder> {
	if (markdown.length > maxMarkdownLength || deeplyNested.test(markdown)) return () => undefined
	const headings = await headingsIn(markdown, abortSignal)
	/** The headings by line, from each heading to the next. */
	const byLine: string[] = []
	const above: Heading[] = []
	const lineCount = markdown.split(/\r\n|\n|\r/u).length
	for (const [index, heading] of headings.entries()) {
		while ((above.at(-1)?.depth ?? 0) >= heading.depth) above.pop()
		above.push(heading)
		const path = above.map(({ depth, text }) => `${'#'.repeat(depth)} ${text}`).join(' > ')
		const end = headings[index + 1]?.line ?? lineCount + 1
		for (let line = heading.line; line < end; line += 1) byLine[line] = path
	}
	return (line) => byLine[line]
}

async function headingsIn(markdown: string, abortSignal: AbortSignal): Promise<readonly Heading[]> {
	// Blanked, not cut, so the lines keep their numbers.
	const body = markdown.replace(frontMatter, (matter) => matter.replaceAll(/[^\r\n]/gu, ' '))
	const document = parse({ extensions: [blocksOnly] }).document()
	const chunksOf = preprocess()
	const nextTurn = takingTurns(abortSignal)
	// Line by line, so an abort gets a turn in between.
	for (const line of body.split(lineEnd)) {
		document.write(chunksOf(line))
		await nextTurn()
	}
	const events = postprocess(document.write(chunksOf('', undefined, true)))
	const headings: Heading[] = []
	let containersAround = 0
	let depth = 0
	let text = ''
	for (const [kind, token] of events) {
		if (containers.has(token.type)) containersAround += kind === 'enter' ? 1 : -1
		if (containersAround > 0) continue
		if (kind === 'exit') {
			if (token.type !== 'atxHeading' && token.type !== 'setextHeading') continue
			headings.push({ line: token.start.line, depth, text })
			depth = 0
			text = ''
			continue
		}
		const written = body.slice(token.start.offset, token.end.offset)
		// A heading may close with a sequence too: the first one counts.
		if (token.type === 'atxHeadingSequence' && depth === 0) depth = written.length
		if (token.type === 'setextHeadingLineSequence') depth = written.startsWith('=') ? 1 : 2
		if (token.type === 'atxHeadingText' || token.type === 'setextHeadingText') text = cutLine(written.replaceAll(/\s+/gu, ' '))
	}
	return headings
}
