import { readFile } from 'node:fs/promises'
import { HeadingIndex, type IndexedHeading } from '@mesh-flow/protocol'

/** The headings of a file, by its path in the mount, in the order of their lines. */
export type MountHeadings = ReadonlyMap<string, readonly IndexedHeading[]>

/** What's read already, by index file. Its name holds a hash of the mount's content, so it never goes stale. */
const headingsByIndexFile = new Map<string, MountHeadings>()

/** Reads the headings the build found in a mount, once per run. None without an index: the build found no headings. */
export async function mountHeadings(indexFile: string | undefined, abortSignal: AbortSignal): Promise<MountHeadings> {
	if (indexFile === undefined) return new Map()
	const kept = headingsByIndexFile.get(indexFile)
	if (kept !== undefined) return kept
	const index = HeadingIndex.parse(JSON.parse(await readFile(indexFile, { encoding: 'utf8', signal: abortSignal })))
	const headings = new Map(index.map((entry) => [entry.file, entry.headings]))
	headingsByIndexFile.set(indexFile, headings)
	return headings
}
