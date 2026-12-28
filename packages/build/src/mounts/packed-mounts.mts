import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { appMountsFolder, type HeadingIndex } from '@mesh-flow/protocol'
import type { MountSource } from './mount-source.mts'

/** A file the build writes into the app's mounts folder: copied, or a text such as rewritten Markdown. */
export type PackedFile = { readonly to: string; readonly from: string } | { readonly to: string; readonly text: string }

/** Where a mount's files go in the built app, relative to it: `mounts/<hash>/<path in the repository>`. */
export function packedPath(hash: string, relative: string): string {
	return path.posix.join(appMountsFolder, hash, relative)
}

/**
 * Where a mount is in the built app, as code for its URL. It's worked out when the app runs, from
 * where the built entry file is then. A folder's ends in `/`.
 */
export function packedLocation(source: Pick<MountSource, 'kind' | 'hash' | 'relative'>): string {
	const encoded = packedPath(source.hash, source.relative).split('/').map(encodeURIComponent).join('/')
	return urlOf(`./${encoded}${source.kind === 'folder' ? '/' : ''}`)
}

/** A mount's {@link HeadingIndex} in the built app: the file, next to the mount's folder, and code for its URL. */
export interface PackedHeadings {
	readonly file: PackedFile
	readonly location: string
}

/** Packs the headings of the mount with this hash, or nothing when it has none. */
export function packedHeadings(hash: string, index: HeadingIndex): PackedHeadings | undefined {
	if (index.length === 0) return undefined
	// Beside the mount, not in it, so an agent doesn't come across it.
	const to = path.posix.join(appMountsFolder, `${hash}.headings.json`)
	return { file: { to, text: JSON.stringify(index) }, location: urlOf(`./${to}`) }
}

/** Code for a URL relative to the built entry file. */
function urlOf(relative: string): string {
	return `new URL(${JSON.stringify(relative)}, import.meta.url)`
}

/** The files a mount packs, copied as they are. */
export function packedFiles(source: MountSource): readonly PackedFile[] {
	return source.files.map((file) => ({ to: packedPath(source.hash, file.relative), from: file.absolute }))
}

/** Writes the packed files into the built app in `out`, and the folders of mounts that hold none. */
export async function writePacked(
	out: string,
	files: readonly PackedFile[],
	folders: readonly string[],
	abortSignal: AbortSignal,
): Promise<void> {
	for (const folder of folders) await mkdir(path.join(out, folder), { recursive: true })
	for (const file of files) {
		abortSignal.throwIfAborted()
		const target = path.join(out, file.to)
		await mkdir(path.dirname(target), { recursive: true })
		if ('from' in file) await copyFile(file.from, target)
		else await writeFile(target, file.text, { signal: abortSignal })
	}
}
