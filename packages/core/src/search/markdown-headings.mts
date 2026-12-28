import { parse, postprocess, preprocess } from 'micromark'
import { cutLine } from './cut-line.mts'
import { oncePerKey } from './once-per-key.mts'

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
 * The most characters of Markdown whose headings are read. Parsing can't be interrupted, and a
 * longer text would hold up an abort for seconds.
 */
export const maxMarkdownLength = 1_000_000

/** The front matter a Markdown file may start with. As Markdown, its last line would be a heading. */
const frontMatter = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?=\r?\n|$)/u

/** What holds text of its own: a heading in a quote or a list says nothing about the text after it. */
const containers = new Set(['blockQuote', 'listOrdered', 'listUnordered'])

const finderOf = oncePerKey<HeadingFinder>()

/**
 * The headings of a mounted Markdown file, read once per run: parsing takes nearly all the time of a
 * search. A mount's path holds a hash of its content, so what's kept never goes stale.
 */
export function mountedHeadings(file: string, markdown: string): HeadingFinder {
	return finderOf(file, () => headingFinder(markdown))
}

function headingFinder(markdown: string): HeadingFinder {
	if (markdown.length > maxMarkdownLength) return () => undefined
	const headings = headingsIn(markdown)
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

function headingsIn(markdown: string): readonly Heading[] {
	// Blanked, not cut, so the lines keep their numbers.
	const body = markdown.replace(frontMatter, (matter) => matter.replaceAll(/[^\r\n]/gu, ' '))
	const events = postprocess(
		parse()
			.document()
			.write(preprocess()(body, undefined, true)),
	)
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
