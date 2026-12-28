import { lstat, readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { Ignore } from '@balena/dockerignore'
import picomatch from 'picomatch'
import type { Dockerfile } from './dockerfile.mts'
import { hasErrorCode } from './has-error-code.mts'

/** A file of the build context that a `COPY` takes. */
export interface ContextFile {
	/** Its path in the build context, with `/` between folders. */
	readonly relative: string
	/** Its path on this machine. */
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

/** What the context holds, apart from what `.dockerignore` leaves out, by its path in the context. */
type ContextEntry =
	| { readonly kind: 'file'; readonly relative: string; readonly absolute: string; readonly mode: number }
	| { readonly kind: 'folder'; readonly relative: string }
	| { readonly kind: 'link'; readonly relative: string }

/**
 * The files of the build context in `directory` that the Dockerfile's `COPY` steps take, sorted,
 * without what `.dockerignore` leaves out. Only these are packed with the app and hashed, so a change
 * anywhere else in the context doesn't rebuild the image.
 *
 * A source is a path or a pattern in the context; one that starts with `/` is in it too, as
 * `docker build` reads it. A pattern matches as Docker's does: `*`, `?` and `[...]` within one
 * folder, also names that start with a `.`, and `**` across folders. A source that leaves the
 * context, matches nothing, or takes a symbolic link, also through a folder on its way, is a problem.
 * Only `.dockerignore` in the context is read, not one named after the Dockerfile.
 */
export async function contextFiles(directory: string, dockerfile: Dockerfile, abortSignal: AbortSignal): Promise<ContextReading> {
	abortSignal.throwIfAborted()
	const copies = dockerfile.steps.flatMap((step) => (step.kind === 'copy' ? [step] : []))
	if (copies.length === 0) return { success: true, files: [] }
	const rules = await dockerignoreRules(directory, abortSignal)
	const context: Context = { directory, ignore: createIgnore().add(rules), excepts: canExcept(rules), abortSignal }
	const problems: string[] = []
	const files = new Map<string, ContextFile>()
	for (const step of copies) {
		for (const source of step.sources) {
			const taken = await sourceFiles(context, source)
			if ('problem' in taken) problems.push(`line ${String(step.line)}: COPY ${source} ${taken.problem}`)
			else for (const file of taken.files) files.set(file.relative, file)
		}
	}
	if (problems.length > 0) return { success: false, problems }
	return { success: true, files: [...files.values()].toSorted((left, right) => byCodePoint(left.relative, right.relative)) }
}

/** What a walk of the context goes by. */
interface Context {
	readonly directory: string
	readonly ignore: Ignore
	/** Whether a `.dockerignore` rule takes something back, so an ignored folder is walked all the same. */
	readonly excepts: boolean
	readonly abortSignal: AbortSignal
}

type SourceFiles = { readonly files: readonly ContextFile[] } | { readonly problem: string }

/** The files one `COPY` source takes, walking only the folder it names or its pattern starts in. */
async function sourceFiles(context: Context, source: string): Promise<SourceFiles> {
	const relative = path.posix.normalize(source.replace(/^\/+/, '') || '.')
	if (relative === '..' || relative.startsWith('../')) return { problem: 'leaves the build context.' }
	const pattern = patternCharacters.test(relative)
	const start = pattern ? picomatch.scan(relative).base : relative === '.' ? '' : relative
	const reached = await reach(context, start)
	if ('problem' in reached) return reached
	const entries = reached.entries
	const isMatch = picomatch(relative, patternOptions)
	// A path takes all it reached; a pattern takes what it matches, and what's in the folders it matches.
	const roots = pattern ? entries.filter((entry) => isMatch(entry.relative)) : []
	const taken = pattern
		? entries.filter((entry) => roots.some((root) => entry.relative === root.relative || under(entry.relative, root.relative)))
		: entries
	const [link] = taken.filter((entry) => entry.kind === 'link')
	if (link !== undefined) return { problem: `takes ${link.relative}, a symbolic link: copy what it points at.` }
	const files = taken.flatMap((entry) =>
		entry.kind === 'file' ? [{ relative: entry.relative, absolute: entry.absolute, mode: entry.mode }] : [],
	)
	if (files.length === 0) return { problem: "matches no file that .dockerignore doesn't leave out." }
	return { files }
}

/** How Docker matches a `COPY` pattern: names that start with a `.` too, and no braces, extglobs or negation. */
const patternOptions: picomatch.PicomatchOptions = { dot: true, nobrace: true, noextglob: true, nonegate: true }

type Reached = { readonly entries: readonly ContextEntry[] } | { readonly problem: string }

/**
 * The entries at `start` and under it, after checking each folder on the way there: one that is a
 * symbolic link is a problem, one that isn't there leaves nothing. `''` is the whole context.
 */
async function reach(context: Context, start: string): Promise<Reached> {
	const parts = start === '' ? [] : start.split('/')
	for (const [index] of parts.entries()) {
		const relative = parts.slice(0, index + 1).join('/')
		const status = await lstatIfThere(path.join(context.directory, relative))
		if (status === undefined) return { entries: [] }
		if (status.isSymbolicLink()) return { problem: `takes ${relative}, a symbolic link: copy what it points at.` }
		if (index < parts.length - 1 && !status.isDirectory()) return { entries: [] }
		if (index === parts.length - 1 && !status.isDirectory()) {
			if (!status.isFile() || context.ignore.ignores(relative)) return { entries: [] }
			return { entries: [fileEntry(relative, path.join(context.directory, relative), status.mode)] }
		}
	}
	const entries: ContextEntry[] = []
	if (start !== '' && !context.ignore.ignores(start)) entries.push({ kind: 'folder', relative: start })
	if (start === '' || !context.ignore.ignores(start) || context.excepts) await walk(context, start, entries)
	return { entries }
}

/**
 * Adds every file, folder and symbolic link under `relative` that `.dockerignore` doesn't leave out,
 * without following links. An ignored folder is skipped whole unless a rule could take something in it back.
 */
async function walk(context: Context, relative: string, entries: ContextEntry[]): Promise<void> {
	context.abortSignal.throwIfAborted()
	for (const name of await readdir(path.join(context.directory, relative))) {
		const child = relative === '' ? name : `${relative}/${name}`
		const absolute = path.join(context.directory, child)
		const status = await lstat(absolute)
		const ignored = context.ignore.ignores(child)
		if (status.isDirectory()) {
			if (!ignored) entries.push({ kind: 'folder', relative: child })
			if (!ignored || context.excepts) await walk(context, child, entries)
		} else if (ignored) continue
		else if (status.isSymbolicLink()) entries.push({ kind: 'link', relative: child })
		else if (status.isFile()) entries.push(fileEntry(child, absolute, status.mode))
	}
}

function fileEntry(relative: string, absolute: string, mode: number): ContextEntry {
	return { kind: 'file', relative, absolute, mode: (mode & anyExecute) === 0 ? regularMode : executableMode }
}

async function lstatIfThere(absolute: string) {
	try {
		return await lstat(absolute)
	} catch (error) {
		if (hasErrorCode(error, 'ENOENT')) return undefined
		throw error
	}
}

/** Whether `relative` is in the folder `folder`, at any depth. */
function under(relative: string, folder: string): boolean {
	return relative.startsWith(`${folder}/`)
}

/** Orders by code point, the same on every machine, unlike a comparison by the machine's locale. */
function byCodePoint(left: string, right: string): number {
	if (left === right) return 0
	return left < right ? -1 : 1
}

/** The lines of the context's `.dockerignore`, or none when it has none. */
async function dockerignoreRules(directory: string, abortSignal: AbortSignal): Promise<string[]> {
	try {
		const text = await readFile(path.join(directory, dockerignoreFile), { encoding: 'utf8', signal: abortSignal })
		return text.split(/\r?\n/)
	} catch (error) {
		if (hasErrorCode(error, 'ENOENT')) return []
		throw error
	}
}

/** Whether a rule takes something back that an earlier one left out, such as `!docs/README.md`. */
function canExcept(rules: readonly string[]): boolean {
	return rules.some((rule) => rule.trim().startsWith('!'))
}
