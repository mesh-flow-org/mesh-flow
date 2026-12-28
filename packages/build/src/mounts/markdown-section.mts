import { parse, postprocess, preprocess } from 'micromark'

/** A heading in a Markdown text. */
export interface Heading {
	/** From 1. */
	readonly line: number
	/** 1 for `#`, 2 for `##`. */
	readonly depth: number
	readonly text: string
}

/** The most characters of a heading that are kept: a search gives an agent all of them with each hit. */
export const maxHeadingLength = 300

/** How micromark writes line breaks, in what it looks constructs up by. */
const codes = { carriageReturn: -5, lineFeed: -4, carriageReturnLineFeed: -3 } as const

/** What holds text of its own: a heading in a quote or a list says nothing about the text after it. */
const containers = new Set(['blockQuote', 'listOrdered', 'listUnordered'])

/** A part of a Markdown text that's parsed on its own. */
export interface Section {
	/** Adds a line, with its line break. */
	readonly add: (line: string) => void
	/** How many characters it has. */
	readonly length: () => number
	/** How many lines it has. */
	readonly lines: () => number
	/** Whether the next line still belongs to a block that goes on after a blank line: fenced code or HTML. */
	readonly isInsideBlock: () => boolean
	/** Parses what's left, and gives the headings. */
	readonly end: () => readonly Heading[]
}

/**
 * A parser that leaves what's inside a paragraph unread, such as links and emphasis, except for its
 * line breaks: headings don't need it, and it takes quadratic time in one step that can't be
 * interrupted. Taken out here, because a construct that's only disabled still costs that time.
 */
function blockParser(): ReturnType<typeof parse> {
	const parser = parse()
	const {
		[codes.carriageReturn]: carriageReturn,
		[codes.lineFeed]: lineFeed,
		[codes.carriageReturnLineFeed]: both,
	} = parser.constructs.text
	parser.constructs.text = {
		[codes.carriageReturn]: carriageReturn,
		[codes.lineFeed]: lineFeed,
		[codes.carriageReturnLineFeed]: both,
	}
	return parser
}

/** Starts a section at this line of the text, from 1: its headings say which line of the text they're on. */
export function startSection(firstLine: number): Section {
	const document = blockParser().document()
	const chunksOf = preprocess()
	let text = ''
	let lines = 0
	return {
		add: (line) => {
			text += line
			lines += 1
			document.write(chunksOf(line))
		},
		length: () => text.length,
		lines: () => lines,
		// oxlint-disable-next-line eslint/no-underscore-dangle -- micromark's only way to say what the line before ended in
		isInsideBlock: () => document.events.at(-1)?.[1]._tokenizer?.currentConstruct?.concrete === true,
		end: () => headingsFromEvents(postprocess(document.write(chunksOf('', undefined, true))), text, firstLine),
	}
}

function headingsFromEvents(events: ReturnType<typeof postprocess>, markdown: string, firstLine: number): readonly Heading[] {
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
