import { parse, postprocess, preprocess } from 'micromark'

/** Where a link in Markdown points, and where in the text that is. */
export interface MarkdownLink {
	/** The destination as written, such as `../schemas/#tables`. */
	readonly destination: string
	readonly start: number
	readonly end: number
}

/** The token types micromark gives a link's, an image's and a definition's destination. */
const destinationTokens = new Set(['resourceDestinationString', 'definitionDestinationString'])

/**
 * The links, images and link definitions in `markdown`, in order. Code spans and code blocks hold
 * none: they're text, not links.
 */
export function markdownLinks(markdown: string): readonly MarkdownLink[] {
	const events = postprocess(
		parse()
			.document()
			.write(preprocess()(markdown, undefined, true)),
	)
	return events
		.filter(([kind, token]) => kind === 'enter' && destinationTokens.has(token.type))
		.map(([, token]) => ({
			destination: markdown.slice(token.start.offset, token.end.offset),
			start: token.start.offset,
			end: token.end.offset,
		}))
}

/** A destination split in the path and what follows it (`?query`, `#fragment`). */
export interface RelativeDestination {
	/** Decoded, such as `../my schemas/`. */
	readonly path: string
	/** Such as `#tables`, or empty. */
	readonly suffix: string
}

/** A pattern for a destination that names a scheme, such as `https:` or `mailto:`. */
const scheme = /^[a-z][a-z\d+.-]*:/iu

/**
 * The path of a link into the repository, or nothing for a link elsewhere: a URL, an absolute or
 * protocol-relative path, or only a fragment in the same document.
 */
export function relativeDestination(destination: string): RelativeDestination | undefined {
	if (scheme.test(destination) || destination.startsWith('/') || destination.startsWith('#') || destination === '') {
		return undefined
	}
	const suffixAt = destination.search(/[?#]/u)
	const written = suffixAt === -1 ? destination : destination.slice(0, suffixAt)
	if (written === '') return undefined
	return { path: decodeURI(written), suffix: suffixAt === -1 ? '' : destination.slice(suffixAt) }
}
