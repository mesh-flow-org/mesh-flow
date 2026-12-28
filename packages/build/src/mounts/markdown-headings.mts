import { setImmediate } from 'node:timers/promises'
import type { IndexedHeading } from '@mesh-flow/protocol'
import { startSection, type Heading } from './markdown-section.mts'

/**
 * A line that opens a hundred quotes or lists in each other: the one line whose own parsing takes
 * seconds, which nothing can interrupt. A rule of a hundred spaced dashes matches too, and costs the
 * file its headings.
 */
const deeplyNested = /^(?:[ \t]*(?:>|(?:[*+-]|\d{1,9}[.)])[ \t])){100}/mu

const loneCarriageReturn = /\r(?!\n)/gu

/** Splits a text after each line break, and keeps the breaks. */
const lineEnd = /(?<=\n)/u

/** Marks a file as Unicode, and isn't part of its first line. */
const byteOrderMark = /^\uFEFF/u

/** The front matter a Markdown file may start with. As Markdown, its last line would be a heading. */
const frontMatter = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?=\r?\n|$)/u

/** A line that starts a block of its own when a blank one comes before it: nothing around it goes on without an indent. */
const unindented = /^\S/u

/** A heading that ends any paragraph, quote or list before it, also without a blank line. */
const unindentedHeading = /^#{1,6}(?:[ \t\r\n]|$)/u

/** Only spaces and tabs, as Markdown has it: a line with a no-break space goes on with the paragraph. */
const blank = /^[ \t]*[\r\n]*$/u

/**
 * How many characters are parsed together, at least. The parser's time grows with the square of a
 * text with many lists, and its memory is hundreds of times the text, so a long one goes in sections.
 */
const minSectionLength = 1000

/**
 * The most lines of a section, which only gets this long when a single block does, such as a table or
 * fenced code. A nested list this long takes seconds, and one twice as long four times that.
 */
export const maxSectionLines = 20_000

/**
 * The headings of a Markdown text, each with the ones it falls under. Nothing when the text can't be
 * read in reasonable time: a line opens a hundred quotes or lists, or a single block has over
 * {@link maxSectionLines} lines.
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
	const body = markdown
		// The parser holds a line back when it ends in one, as a newline may follow.
		.replaceAll(loneCarriageReturn, '\n')
		// Blanked, not cut, so the lines keep their numbers.
		.replace(frontMatter, (matter) => matter.replaceAll(/[^\r\n]/gu, ' '))
	const headings: Heading[] = []
	let section = startSection(1)
	let afterBlank = false
	for (const [index, line] of body.split(lineEnd).entries()) {
		const startsBlock = unindentedHeading.test(line) || (afterBlank && unindented.test(line))
		if (startsBlock && section.length() > minSectionLength && !section.isInsideBlock()) {
			headings.push(...section.end())
			section = startSection(index + 1)
		}
		section.add(line)
		if (section.lines() > maxSectionLines) return undefined
		afterBlank = blank.test(line)
		// Line by line, so an abort gets a turn in between.
		await setImmediate(undefined, { signal: abortSignal })
	}
	return [...headings, ...section.end()]
}
