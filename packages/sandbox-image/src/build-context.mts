import { glob, lstat, readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { Ignore } from '@balena/dockerignore'
import type { Dockerfile } from './dockerfile.mts'

/** A file of the build context that a `COPY` takes. */
export interface ContextFile {
	/** Its path in the build context, with `/` between folders. */
	readonly relative: string
	readonly absolute: string
	/**
	 * `0o755` when it's executable, else `0o644`, as git keeps it. Windows has no executable bit, so
	 * there every file is `0o644`: make a script executable with a `RUN chmod` after the `COPY`.
	 */
	readonly mode: number
}

/** What {@link contextFiles} finds: the files, or what's wrong with the sources. */
export type ContextReading =
	| { readonly success: true; readonly files: readonly ContextFile[] }
	| { readonly success: false; readonly problems: readonly string[] }

/**
 * The package is CommonJS with the function as the module itself, while its types declare a default
 * export, so an import would type it wrong under NodeNext.
 */
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the module is the function its types declare
const createIgnore = createRequire(import.meta.url)('@balena/dockerignore') as () => Ignore

/** The file in the build context that leaves files out of it, as `docker build` reads it. */
export const dockerignoreFile = '.dockerignore'

/** The executable bits of a file's mode, for its owner, its group and the rest. */
const anyExecute = 0o111

/** The mode of a file in the context that isn't executable. */
const regularMode = 0o644

/** The mode of an executable file in the context. */
const executableMode = 0o755

/** Characters that make a `COPY` source a pattern rather than a path. */
const patternCharacters = /[*?[]/

/**
 * The files of the build context in `directory` that the Dockerfile's `COPY` steps take, sorted,
 * without what `.dockerignore` leaves out. Only these are packed with the app and hashed, so a change
 * anywhere else in the context doesn't rebuild the image.
 *
 * A source is a path or a pattern in the context; one that starts with `/` is in it too, as
 * `docker build` reads it. A source that leaves the context, matches nothing, or is a symbolic link is
 * a problem.
 */
export async function contextFiles(directory: string, dockerfile: Dockerfile, abortSignal: AbortSignal): Promise<ContextReading> {
	const ignore = createIgnore().add(await dockerignoreRules(directory, abortSignal))
	const problems: string[] = []
	const files = new Map<string, ContextFile>()
	for (const step of dockerfile.steps) {
		if (step.kind !== 'copy') continue
		for (const source of step.sources) {
			abortSignal.throwIfAborted()
			const problem = (message: string) => problems.push(`line ${String(step.line)}: COPY ${source} ${message}`)
			const relative = path.posix.normalize(source.replace(/^\/+/, '') || '.')
			if (relative === '..' || relative.startsWith('../')) {
				problem('leaves the build context.')
				continue
			}
			const matched = patternCharacters.test(relative) ? await matches(directory, relative) : [relative]
			const found: ContextFile[] = []
			let refused = false
			for (const match of matched) {
				const walked = await walk(directory, match === '.' ? '' : match, ignore)
				if ('problem' in walked) {
					problem(walked.problem)
					refused = true
				} else found.push(...walked.files)
			}
			if (found.length === 0 && !refused) problem("matches no file that .dockerignore doesn't leave out.")
			for (const file of found) files.set(file.relative, file)
		}
	}
	if (problems.length > 0) return { success: false, problems }
	return { success: true, files: [...files.values()].toSorted((left, right) => left.relative.localeCompare(right.relative)) }
}

async function dockerignoreRules(directory: string, abortSignal: AbortSignal): Promise<string[]> {
	const text = await readFile(path.join(directory, dockerignoreFile), { encoding: 'utf8', signal: abortSignal }).catch(() => '')
	return text.split(/\r?\n/)
}

/** The paths a pattern matches in the context, with `/` between folders. */
async function matches(directory: string, pattern: string): Promise<string[]> {
	const found: string[] = []
	for await (const match of glob(pattern, { cwd: directory })) found.push(match.split(path.sep).join('/'))
	return found
}

type Walked = { readonly files: readonly ContextFile[] } | { readonly problem: string }

/** The files at `relative`, a file or a folder in the context, that aren't ignored. `''` is the whole context. */
async function walk(directory: string, relative: string, ignore: Ignore): Promise<Walked> {
	const absolute = path.join(directory, relative)
	const status = await lstat(absolute).catch(() => undefined)
	if (status === undefined) return { files: [] }
	if (relative !== '' && ignore.ignores(relative)) return { files: [] }
	if (status.isSymbolicLink()) return { problem: `takes ${relative}, a symbolic link: copy what it points at.` }
	if (status.isFile()) return { files: [{ relative, absolute, mode: (status.mode & anyExecute) === 0 ? regularMode : executableMode }] }
	if (!status.isDirectory()) return { files: [] }
	const files: ContextFile[] = []
	for (const entry of await readdir(absolute)) {
		const walked = await walk(directory, relative === '' ? entry : `${relative}/${entry}`, ignore)
		if ('problem' in walked) return walked
		files.push(...walked.files)
	}
	return { files }
}
