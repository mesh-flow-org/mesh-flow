import { counted } from '../render/counted.mts'
import { toPrompt } from '../render/to-prompt.mts'
import type { SearchedFiles, SearchHit } from './search-files.mts'

/**
 * What a mount's `.search` found. An agent gets it as text, the way `grep` prints it. When there's
 * more than fits, it holds the first part, `total` counts everything, and `fullResult` is a file
 * with all of it, up to 10,000 lines.
 */
export interface SearchResult {
	/** How many lines match, or how many files when only `files` was given. */
	readonly total: number
	/** The matching lines. None when only `files` was given. */
	readonly hits: readonly SearchHit[]
	/** The files with a match, or the files found, absolute. Only those in this part of the result. */
	readonly files: readonly string[]
	/** Files that weren't searched, because they have a line of over 100 million characters. */
	readonly skipped: readonly string[]
	/**
	 * The file in the run's workspace with everything, as text, when this is only the first part. Of
	 * matching lines it holds the first 10,000, and very long ones are cut in it too.
	 */
	readonly fullResult?: string
	[toPrompt](): string
}

/** What a search found, before it's cut to what an agent gets. */
export type Found = ({ readonly kind: 'lines' } & SearchedFiles) | { readonly kind: 'files'; readonly files: readonly string[] }

/** The most matching lines in a result. */
export const maxHits = 50

/** The most files in a result of file names. */
const maxFiles = 200

/** The most characters of matches, or of file names, in a result. */
const maxLength = 16_000

/**
 * Makes the result of a search, cut to what an agent can take in. `writeFull` keeps the whole text
 * when it's cut and says where, or gives nothing when there's nowhere to keep it.
 */
export async function searchResult(found: Found, writeFull: (text: string) => Promise<string | undefined>): Promise<SearchResult> {
	const shown = firstPart(found)
	const kept = countOf(found)
	const total = found.kind === 'lines' ? found.total : kept
	const fullResult = countOf(shown) < kept ? await writeFull(`${textOf(found)}\n`) : undefined
	const skipped = found.kind === 'lines' ? found.skipped : []
	const render = () => {
		const notSearched = skipped.length === 0 ? '' : `\n\nNot searched, because they have a line that's too long: ${skipped.join(', ')}`
		return `${renderFound()}${notSearched}`
	}
	const renderFound = () => {
		const noun = found.kind === 'lines' ? 'matching line' : 'file'
		if (total === 0) return `No ${noun}s found.`
		if (countOf(shown) === total) return `${counted(total, noun)}:\n\n${textOf(shown)}`
		const inFile = kept === total ? 'All of them' : `The first ${kept}`
		const rest = fullResult === undefined ? 'Narrow the search to see the rest.' : `${inFile} are in ${fullResult}.`
		return `${counted(total, noun)}, of which the first ${countOf(shown)}. ${rest}\n\n${textOf(shown)}`
	}
	return Object.freeze({
		total,
		hits: shown.kind === 'lines' ? shown.hits : [],
		files: shown.kind === 'files' ? shown.files : [...new Set(shown.hits.map((hit) => hit.path))],
		skipped,
		...(fullResult === undefined ? {} : { fullResult }),
		[toPrompt]: render,
	})
}

/** How many hits or files there are, not counting hits that weren't kept. */
function countOf(found: Found): number {
	return found.kind === 'lines' ? found.hits.length : found.files.length
}

/** The first hits or files that fit, and always at least one. */
function firstPart(found: Found): Found {
	if (found.kind === 'files') return { kind: 'files', files: fitting(found.files, maxFiles, (file) => file.length) }
	return { ...found, hits: fitting(found.hits, maxHits, (hit) => textOfHits([hit]).length) }
}

function fitting<Item>(items: readonly Item[], maxItems: number, lengthOf: (item: Item) => number): readonly Item[] {
	let length = 0
	const first = items.slice(0, maxItems)
	const tooMany = first.findIndex((item, index) => {
		length += lengthOf(item)
		return index > 0 && length > maxLength
	})
	return tooMany === -1 ? first : first.slice(0, tooMany)
}

function textOf(found: Found): string {
	return found.kind === 'files' ? found.files.join('\n') : textOfHits(found.hits)
}

/** Hits as `grep` prints them: under their file, a match as `12: text`, a line around it as `11- text`. */
function textOfHits(hits: readonly SearchHit[]): string {
	const blocks: string[] = []
	let previous: SearchHit | undefined
	let lines = new Map<number, string>()
	const endBlock = () => {
		if (lines.size > 0) blocks.push([...lines.values()].join('\n'))
		lines = new Map()
	}
	for (const hit of hits) {
		const newFile = previous?.path !== hit.path
		const newHeading = newFile || previous?.heading !== hit.heading
		const first = hit.line - hit.before.length
		if (newHeading || !(lines.has(first) || lines.has(first - 1))) endBlock()
		if (newFile) blocks.push(hit.path)
		if (newHeading && hit.heading !== undefined) blocks.push(hit.heading)
		for (const [index, text] of hit.before.entries()) {
			const line = first + index
			if (!lines.has(line)) lines.set(line, `${line}- ${text}`)
		}
		lines.set(hit.line, `${hit.line}: ${hit.text}`)
		for (const [index, text] of hit.after.entries()) {
			const line = hit.line + 1 + index
			lines.set(line, `${line}- ${text}`)
		}
		previous = hit
	}
	endBlock()
	return blocks.join('\n\n')
}
