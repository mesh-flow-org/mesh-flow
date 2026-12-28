import { parse, postprocess, preprocess } from 'micromark'

/** A heading in a Markdown text. */
interface Heading {
	/** From 1. */
	readonly line: number
	/** 1 for `#`, 2 for `##`. */
	readonly depth: number
	readonly text: string
}

/** The front matter a Markdown file may start with. As Markdown, its last line would be a heading. */
const frontMatter = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?=\r?\n|$)/u

/** The headings a line falls under, outermost first, or nothing above the first heading. */
export type HeadingFinder = (line: number) => string | undefined

/** The finder of each mounted file, by its path. */
const finders = new Map<string, HeadingFinder>()

/**
 * The {@link headingFinder} of a mounted file, made once per run: parsing Markdown takes nearly all
 * the time of a search. A mount's path holds a hash of its content, so a finder never goes stale.
 */
export function mountedHeadings(file: string, markdown: string): HeadingFinder {
	const known = finders.get(file)
	if (known !== undefined) return known
	const finder = headingFinder(markdown)
	finders.set(file, finder)
	return finder
}

/**
 * Finds the headings a line of `markdown` falls under, outermost first, such as
 * `# Guide > ## Setup`. Nothing for a line above the first heading. A `#` in a code block is no heading.
 */
function headingFinder(markdown: string): HeadingFinder {
	const headings = headingsIn(markdown)
	return (line) => {
		const path: Heading[] = []
		for (const heading of headings) {
			if (heading.line > line) break
			while ((path.at(-1)?.depth ?? 0) >= heading.depth) path.pop()
			path.push(heading)
		}
		return path.length === 0 ? undefined : path.map(({ depth, text }) => `${'#'.repeat(depth)} ${text}`).join(' > ')
	}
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
	let line = 0
	let depth = 0
	let text = ''
	for (const [kind, token] of events) {
		const written = body.slice(token.start.offset, token.end.offset)
		if (kind === 'enter' && (token.type === 'atxHeading' || token.type === 'setextHeading')) {
			line = token.start.line
			depth = 0
			text = ''
		} else if (kind === 'enter' && token.type === 'atxHeadingSequence') {
			// A heading may close with a sequence too: the first one counts.
			if (depth === 0) depth = written.length
		} else if (kind === 'enter' && token.type === 'setextHeadingLineSequence') depth = written.startsWith('=') ? 1 : 2
		else if (kind === 'enter' && (token.type === 'atxHeadingText' || token.type === 'setextHeadingText')) {
			text = written.replaceAll(/\s+/gu, ' ')
		} else if (kind === 'exit' && (token.type === 'atxHeading' || token.type === 'setextHeading')) {
			headings.push({ line, depth, text })
		}
	}
	return headings
}
