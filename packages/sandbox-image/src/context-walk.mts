import type { Stats } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import path from 'node:path'
import { contextFileMode } from './context-mode.mts'
import { foldersAndSelf } from './context-path.mts'
import type { Dockerignore } from './dockerignore.mts'
import { hasErrorCode } from './has-error-code.mts'

/** What the context holds, apart from what `.dockerignore` leaves out, by its path in the context. */
export type ContextEntry =
	| { readonly kind: 'file'; readonly relative: string; readonly absolute: string; readonly mode: number }
	| { readonly kind: 'folder'; readonly relative: string }
	| { readonly kind: 'link'; readonly relative: string }

/** What a walk of the build context in `directory` goes by. */
export interface Context {
	readonly directory: string
	readonly dockerignore: Dockerignore
	readonly abortSignal: AbortSignal
}

/** Why a source that takes a symbolic link is refused. */
export function linkProblem(relative: string): string {
	return `takes ${relative}, a symbolic link: copy what it points at, or leave it out in .dockerignore.`
}

/** What {@link reach} finds: the entries, or why they can't be taken. */
type Reached = { readonly entries: readonly ContextEntry[] } | { readonly problem: string }

/**
 * The entries at `start` and under it, after checking each folder on the way there: one that is a
 * symbolic link is a problem, one that isn't there leaves nothing. `''` is the whole context.
 */
export async function reach(context: Context, start: string): Promise<Reached> {
	const folders = start === '' ? [] : foldersAndSelf(start)
	for (const [index, relative] of folders.entries()) {
		const status = await lstatIfThere(path.join(context.directory, relative))
		if (status === undefined) return { entries: [] }
		if (status.isSymbolicLink()) return { problem: linkProblem(relative) }
		if (!status.isDirectory()) {
			const isLast = index === folders.length - 1
			if (!isLast || !status.isFile() || context.dockerignore.leavesOut(relative)) return { entries: [] }
			return { entries: [fileEntry(relative, path.join(context.directory, relative), status.mode)] }
		}
	}
	const entries: ContextEntry[] = []
	if (start === '') await walk(context, start, entries)
	else await visitFolder(context, start, entries)
	return { entries }
}

/**
 * Adds every file, folder and symbolic link under `relative` that `.dockerignore` doesn't leave out,
 * without following links.
 */
async function walk(context: Context, relative: string, entries: ContextEntry[]): Promise<void> {
	context.abortSignal.throwIfAborted()
	for (const name of await readdir(path.join(context.directory, relative))) {
		const child = relative === '' ? name : `${relative}/${name}`
		const absolute = path.join(context.directory, child)
		const status = await lstat(absolute)
		if (status.isDirectory()) await visitFolder(context, child, entries)
		else if (context.dockerignore.leavesOut(child)) continue
		else if (status.isSymbolicLink()) entries.push({ kind: 'link', relative: child })
		else if (status.isFile()) entries.push(fileEntry(child, absolute, status.mode))
	}
}

/**
 * Adds the folder `relative` and what's in it. An ignored folder is skipped, unless an exception
 * could take something in it back; then it's there as far as the files taken back need it, as Docker
 * keeps the folders of a file it lets back in.
 */
async function visitFolder(context: Context, relative: string, entries: ContextEntry[]): Promise<void> {
	if (!context.dockerignore.leavesOut(relative)) {
		entries.push({ kind: 'folder', relative })
		await walk(context, relative, entries)
		return
	}
	if (!context.dockerignore.couldTakeBackIn(relative)) return
	const inside: ContextEntry[] = []
	await walk(context, relative, inside)
	if (inside.length > 0) entries.push({ kind: 'folder', relative }, ...inside)
}

/** A file in the context, with its mode as git keeps it. */
function fileEntry(relative: string, absolute: string, mode: number): ContextEntry {
	return { kind: 'file', relative, absolute, mode: contextFileMode(mode) }
}

/** What's at `absolute`, without following a link, or `undefined` when nothing is. */
async function lstatIfThere(absolute: string): Promise<Stats | undefined> {
	try {
		return await lstat(absolute)
	} catch (error) {
		if (hasErrorCode(error, 'ENOENT')) return undefined
		throw error
	}
}
