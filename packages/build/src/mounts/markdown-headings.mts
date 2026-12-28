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

/** A line that starts a block of its own when a blank one comes before it: nothing around it goes on without an indent. */
const unindented = /^\S/u

const blank = /^\s*$/u

/**
 * How many characters are parsed together, at least. The parser's time grows with the square of a
 * text with many lists, and its memory is hundreds of times the text, so a long one goes in sections.
 */
const sectionLength = 1000

/** The most characters of a section, which only gets this long without a blank line to end it at. */
export const maxSectionLength = 500_000

/**
 * The headings of a Markdown text, each with the ones it falls under. Nothing when the text can't be
 * read in reasonable time: a line opens a hundred quotes or lists, or half a million characters have
 * no blank line to split them at.
 */
export async function headingsOf(markdown: string, abortSignal: AbortSignal): Promise<readonly IndexedHeading[] | undefined> {
	if (deeplyNested.test(markdown)) return undefined
	const headings = await headingsIn(markdown.replace(byteOrderMark, ''), abortSignal)
	const above: Heading[] = []
	return headings?.map((heading) => {
		while ((above.at(-1)?.depth ?? 0) >= heading.depth) above.pop()
		above.push(heading)
		return { line: heading.line, path: above.map(({ depth, text }) => `${'#'.repeat(depth)} ${text}`).join(' > ') }
	})
}

async function headingsIn(markdown: string, abortSignal: AbortSignal): Promise<readonly Heading[] | undefined> {
	// Blanked, not cut, so the lines keep their numbers.
	const body = markdown.replace(frontMatter, (matter) => matter.replaceAll(/[^\r\n]/gu, ' '))
	const headings: Heading[] = []
	let section = startSection(1)
	let afterBlank = false
	for (const [index, line] of body.split(lineEnd).entries()) {
		if (section.length() > maxSectionLength) return undefined
		if (section.length() > sectionLength && afterBlank && unindented.test(line) && !section.isInsideBlock()) {
			headings.push(...section.end())
			section = startSection(index + 1)
		}
		section.add(line)
		afterBlank = blank.test(line)
		// Line by line, so an abort gets a turn in between.
		await setImmediate(undefined, { signal: abortSignal })
	}
	return [...headings, ...section.end()]
}

/** A part of a Markdown text that's parsed on its own. */
interface Section {
	readonly add: (line: string) => void
	readonly length: () => number
	/** Whether the next line still belongs to a block that goes on after a blank line: fenced code or HTML. */
	readonly isInsideBlock: () => boolean
	/** Parses what's left, and gives the headings. */
	readonly end: () => readonly Heading[]
}

function startSection(firstLine: number): Section {
	const document = parse({ extensions: [blocksOnly] }).document()
	const chunksOf = preprocess()
	let text = ''
	return {
		add: (line) => {
			text += line
			document.write(chunksOf(line))
		},
		length: () => text.length,
		// oxlint-disable-next-line eslint/no-underscore-dangle -- micromark's only way to say what the line before ended in
		isInsideBlock: () => document.events.at(-1)?.[1]._tokenizer?.currentConstruct?.concrete === true,
		end: () => headingsFrom(postprocess(document.write(chunksOf('', undefined, true))), text, firstLine),
	}
}

function headingsFrom(events: ReturnType<typeof postprocess>, markdown: string, firstLine: number): readonly Heading[] {
	const headings: Heading[] = []
	let containersAround = 0
	let depth = 0
	let text = ''
	for (const [kind, token] of events) {
		if (containers.has(token.type)) containersAround += kind === 'enter' ? 1 : -1
		if (containersAround > 0) continue
		if (kind === 'exit') {
			if (token.type !== 'atxHeading' && token.type !== 'setextHeading') continue
			headings.push({ line: firstLine + token.start.line - 1, depth, text })
			depth = 0
			text = ''
			continue
		}
		const written = markdown.slice(token.start.offset, token.end.offset)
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
