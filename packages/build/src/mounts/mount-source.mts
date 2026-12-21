import { createHash } from 'node:crypto'
import { realpath } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { toPosix } from '../to-posix.mts'
import type { GitFiles } from './git-files.mts'

/** A file or folder of the app's repository that a mount packs. */
export interface MountSource {
	readonly kind: 'file' | 'folder'
	/** Where it is in the repository, relative to its root, POSIX. */
	readonly relative: string
	/** The files to pack, by their path relative to the repository's root, POSIX. */
	readonly files: readonly MountedSourceFile[]
	/** Hex digits of a hash of the files' names and content. */
	readonly hash: string
}

export interface MountedSourceFile {
	readonly relative: string
	readonly absolute: string
}

/** Real paths as the platform has them, so Windows' short names (`RUNNER~1`) compare with the root's. */
const nativeRealPath = promisify(realpath.native)

/** Hex digits of a mount's hash: enough that two contents of one path never share a folder. */
const hashLength = 12

/** What finding a mount takes: the repository's root by native real path, and git to ask what it ignores. */
export interface MountContext {
	readonly root: string
	readonly git: GitFiles
}

/**
 * Finds what `specifier` names, relative to `fromFolder`: a file or folder inside the app's
 * repository that git doesn't ignore. Files git ignores inside a folder are left out.
 *
 * @throws When it isn't there, is outside the repository, or git ignores it.
 */
export async function findMountSource(specifier: string, fromFolder: string, context: MountContext): Promise<MountSource> {
	const { root, git } = context
	const named = path.resolve(fromFolder, specifier)
	const real = await nativeRealPath(named).catch((error: unknown) => {
		throw new Error(`Mounting ${specifier}: ${named} isn't there.`, { cause: error })
	})
	const relative = insideRoot(real, root, specifier)
	if (await git.ignores(real)) throw new Error(`Mounting ${specifier}: git ignores ${relative}, so it isn't packed with the app.`)
	if (!(await stat(real)).isDirectory()) {
		const files = [{ relative, absolute: real }]
		return { kind: 'file', relative, files, hash: await hashOf(files, relative) }
	}
	const files: MountedSourceFile[] = []
	for (const file of (await git.filesIn(real)).toSorted()) {
		// Listed by git but deleted on disk since, or a submodule.
		const found = await stat(file).catch(() => undefined)
		if (found === undefined || !found.isFile()) continue
		insideRoot(await nativeRealPath(file), root, specifier)
		files.push({ relative: toPosix(path.relative(root, file)), absolute: file })
	}
	return { kind: 'folder', relative, files, hash: await hashOf(files, relative) }
}

/** A hash of a text that stands for a file, such as Markdown with its links rewritten. */
export function hashOfText(text: string): string {
	return createHash('sha256').update(text).digest('hex').slice(0, hashLength)
}

/** `file` relative to `root`, POSIX. Throws when it's outside, also through a link. */
function insideRoot(file: string, root: string, specifier: string): string {
	const relative = path.relative(root, file)
	if (relative === '') return '.'
	if (relative.split(path.sep)[0] === '..' || path.isAbsolute(relative)) {
		throw new Error(`Mounting ${specifier}: ${file} is outside the app's repository, and only what's in it is packed.`)
	}
	return toPosix(relative)
}

/** A hash of each file's name, relative to the mount, and content. */
async function hashOf(files: readonly MountedSourceFile[], mountRelative: string): Promise<string> {
	const hash = createHash('sha256')
	for (const file of files) {
		hash.update(`${path.posix.relative(mountRelative, file.relative)}\0`)
		hash.update(await readFile(file.absolute))
		hash.update('\0')
	}
	return hash.digest('hex').slice(0, hashLength)
}
