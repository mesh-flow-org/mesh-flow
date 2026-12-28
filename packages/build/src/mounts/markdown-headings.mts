import { setImmediate } from 'node:timers/promises'
import type { IndexedHeading } from '@mesh-flow/protocol'
import { parse, postprocess, preprocess } from 'micromark'

/** A heading in a Markdown text. */
interface Heading {
	/** From 1. */
	readonly line: number
	/** 1 for `#`, 2 for `##`. */
	readonly depth: number
	readonly text: string
}

/** The most characters of a heading that are kept: a search gives an agent all of them with each hit. */
export const maxHeadingLength = 300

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

/** Marks a file as Unicode, and isn't part of its first line. */
const byteOrderMark = /^\uFEFF/u

/** The front matter a Markdown file may start with. As Markdown, its last line would be a heading. */
const frontMatter = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?=\r?\n|$)/u

/** What holds text of its own: a heading in a quote or a list says nothing about the text after it. */
const containers = new Set(['blockQuote', 'listOrdered', 'listUnordered'])

/**
 * The headings of a Markdown text, each with the ones it falls under, or nothing when a line opens a
 * hundred quotes or lists, which takes too long to read.
 *
 * With many short lists the time grows with the square of the length: a changelog of a million
 * characters takes about three seconds.
 */
export async function headingsOf(markdown: string, abortSignal: AbortSignal): Promise<readonly IndexedHeading[] | undefined> {
	if (deeplyNested.test(markdown)) return undefined
	const above: Heading[] = []
	return (await headingsIn(markdown.replace(byteOrderMark, ''), abortSignal)).map((heading) => {
		while ((above.at(-1)?.depth ?? 0) >= heading.depth) above.pop()
		above.push(heading)
		return { line: heading.line, path: above.map(({ depth, text }) => `${'#'.repeat(depth)} ${text}`).join(' > ') }
	})
}

async function headingsIn(markdown: string, abortSignal: AbortSignal): Promise<readonly Heading[]> {
	// Blanked, not cut, so the lines keep their numbers.
	const body = markdown.replace(frontMatter, (matter) => matter.replaceAll(/[^\r\n]/gu, ' '))
	const document = parse({ extensions: [blocksOnly] }).document()
	const chunksOf = preprocess()
	// Line by line, so an abort gets a turn in between.
	for (const line of body.split(lineEnd)) {
		document.write(chunksOf(line))
		await setImmediate(undefined, { signal: abortSignal })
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
		if (token.type === 'atxHeadingText' || token.type === 'setextHeadingText') text = cutHeading(written.replaceAll(/\s+/gu, ' '))
	}
	return headings
}

function cutHeading(text: string): string {
	return text.length <= maxHeadingLength ? text : `${text.slice(0, maxHeadingLength).toWellFormed()}…`
}
