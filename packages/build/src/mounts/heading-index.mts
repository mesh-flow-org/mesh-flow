import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { HeadingIndex, IndexedHeading } from '@mesh-flow/protocol'
import { headingsOf } from './markdown-headings.mts'
import { hashOfText, type MountSource } from './mount-source.mts'

const markdownFile = /\.(?:md|markdown)$/iu

/** The headings by a hash of the text, so a rebuild, such as one of `mesh-flow dev`, only reads what changed. */
const known = new Map<string, readonly IndexedHeading[]>()

/** The headings of each Markdown file in a mount. Empty when there are none. */
export async function headingIndex(source: MountSource, abortSignal: AbortSignal): Promise<HeadingIndex> {
	const index: HeadingIndex = []
	for (const file of source.files) {
		if (!markdownFile.test(file.relative)) continue
		const markdown = await readFile(file.absolute, { encoding: 'utf8', signal: abortSignal })
		index.push(...(await indexOfFile(path.posix.relative(source.relative, file.relative), markdown, abortSignal)))
	}
	return index
}

/** The entry of one Markdown file, or none when it has no headings. `file` is its path in the mount. */
export async function indexOfFile(file: string, markdown: string, abortSignal: AbortSignal): Promise<HeadingIndex> {
	const hash = hashOfText(markdown)
	const headings = known.get(hash) ?? (await headingsOf(markdown, abortSignal))
	known.set(hash, headings)
	return headings.length === 0 ? [] : [{ file, headings: [...headings] }]
}
