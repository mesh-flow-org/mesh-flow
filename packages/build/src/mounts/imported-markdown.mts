import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileHeadingIndex, unreadHeadingsWarnings } from './heading-index.mts'
import { markdownLinks, relativeDestination } from './markdown-links.mts'
import { findMountSource, hashOfText, type MountContext, type MountSource } from './mount-source.mts'
import { packedFiles, packedHeadings, packedLocation, packedPath, type PackedFile } from './packed-mounts.mts'

/** An imported Markdown file: the module that stands for it, and what it packs. */
export interface ImportedMarkdown {
	/** JavaScript whose default export is the file's `MountedFile`. */
	readonly code: string
	readonly files: readonly PackedFile[]
	/** The mounts its links point at, folders among them. */
	readonly linked: readonly MountSource[]
	/** What to tell whoever builds the app. */
	readonly warnings: readonly string[]
}

/**
 * Reads an imported Markdown file into a module that mounts it. Its relative links become mounts
 * too: in the packed copy they point at their packed copies, relative, so they work from the file;
 * in `.content` they're absolute, so they work in a prompt. Linked files are packed as they are.
 */
export async function importedMarkdown(file: string, context: MountContext, abortSignal: AbortSignal): Promise<ImportedMarkdown> {
	const own = await findMountSource(file, context.root, context)
	const markdown = await readFile(file, { encoding: 'utf8', signal: abortSignal })
	const linked: MountSource[] = []
	const packedText: string[] = []
	const content: string[] = []
	let at = 0
	for (const link of markdownLinks(markdown)) {
		const destination = relativeDestination(link.destination)
		if (destination === undefined) continue
		const target = await findMountSource(destination.path, path.dirname(file), context).catch((error: unknown) => {
			throw new Error(`A link in ${own.relative} can't be mounted: ${link.destination}`, { cause: error })
		})
		linked.push(target)
		const before = markdown.slice(at, link.start)
		const folderEnd = target.kind === 'folder' ? '/' : ''
		// The file's own hash depends on this text, so `_` stands in for it: only the depth counts.
		const fromPacked = path.posix.relative(path.posix.dirname(packedPath('_', own.relative)), packedPath(target.hash, target.relative))
		packedText.push(before, `${encodeSegments(fromPacked)}${folderEnd}${destination.suffix}`)
		content.push(JSON.stringify(before), packedLocation(target), JSON.stringify(destination.suffix))
		at = link.end
	}
	packedText.push(markdown.slice(at))
	content.push(JSON.stringify(markdown.slice(at)))
	const text = packedText.join('')
	const hash = hashOfText(text)
	const { index, unread } = await fileHeadingIndex('', text, abortSignal)
	const headings = packedHeadings(hash, index)
	const mounted = { kind: 'file' as const, hash, relative: own.relative }
	const code = `import { mount } from '@mesh-flow/core'
export default mount(${JSON.stringify(own.relative)}, {
	kind: 'file',
	location: ${packedLocation(mounted)},
	source: ${JSON.stringify(own.relative)},
	headingsLocation: ${headings?.location},
	content: [${content.join(', ')}],
})
`
	const files = [
		{ to: packedPath(hash, own.relative), text },
		...(headings === undefined ? [] : [headings.file]),
		...linked.flatMap(packedFiles),
	]
	return { code, files, linked, warnings: unreadHeadingsWarnings(own.relative, unread) }
}

/** A relative POSIX path as a URL path: each segment encoded, so `#` or a space in a name still links. */
function encodeSegments(relative: string): string {
	return relative.split('/').map(encodeURIComponent).join('/')
}
