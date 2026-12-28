import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { HeadingIndex, IndexedHeading } from '@mesh-flow/protocol'
import { headingsOf } from './markdown-headings.mts'
import { hashOfText, type MountSource } from './mount-source.mts'

/** What reading the headings of a mount gives. */
export interface FoundHeadings {
	/** Empty when there are none. */
	readonly index: HeadingIndex
	/** The Markdown files whose headings couldn't be read, by their path in the mount. */
	readonly unread: readonly string[]
}

const markdownFile = /\.(?:md|markdown)$/iu

/**
 * The largest Markdown file whose headings are read. The parser takes about 250 times a file's size
 * in memory, so a larger one could end the build.
 */
export const maxMarkdownBytes = 2_000_000

/** Kept between builds in one process, so a rebuild of `mesh-flow dev` only reads what changed. */
const headingsByHash = new Map<string, readonly IndexedHeading[]>()

/** Reads the headings of each Markdown file in a mount. */
export async function mountHeadingIndex(source: MountSource, abortSignal: AbortSignal): Promise<FoundHeadings> {
	const found: FoundHeadings[] = []
	for (const file of source.files) {
		if (!markdownFile.test(file.relative)) continue
		const inMount = path.posix.relative(source.relative, file.relative)
		const { size } = await stat(file.absolute)
		found.push(
			size > maxMarkdownBytes
				? { index: [], unread: [inMount] }
				: await fileHeadingIndex(inMount, await readFile(file.absolute, { encoding: 'utf8', signal: abortSignal }), abortSignal),
		)
	}
	return { index: found.flatMap(({ index }) => index), unread: found.flatMap(({ unread }) => unread) }
}

/** Reads the headings of one Markdown file. `file` is its path in the mount. */
export async function fileHeadingIndex(file: string, markdown: string, abortSignal: AbortSignal): Promise<FoundHeadings> {
	if (Buffer.byteLength(markdown) > maxMarkdownBytes) return { index: [], unread: [file] }
	const hash = hashOfText(markdown)
	const headings = headingsByHash.get(hash) ?? (await headingsOf(markdown, abortSignal))
	if (headings === undefined) return { index: [], unread: [file] }
	headingsByHash.set(hash, headings)
	return { index: headings.length === 0 ? [] : [{ file, headings: [...headings] }], unread: [] }
}

/** What to tell whoever builds the app, for each mount path with headings that couldn't be read. */
export function unreadHeadings(mounted: string, unread: readonly string[]): readonly string[] {
	return unread.map(
		(file) =>
			`${path.posix.join(mounted, file)} is searched without its headings: it's over ${maxMarkdownBytes / 1_000_000} MB, or opens a hundred quotes or lists in one line.`,
	)
}
