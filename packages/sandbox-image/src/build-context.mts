import type { Stats } from 'node:fs'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { Ignore } from '@balena/dockerignore'
import picomatch from 'picomatch'
import { copyPatternMatcher, copySourcePath, isCopyPattern, leavesBuildContext } from './copy-source.mts'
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
const dockerignoreFile = '.dockerignore'

/** The executable bits of a file's mode, for its owner, its group and the rest. */
const anyExecute = 0o111

/** The mode of a file in the context that isn't executable. */
const regularMode = 0o644

/** The mode of an executable file in the context. */
const executableMode = 0o755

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
 * folder, also names that start with a `.`. `**` goes across folders, where Docker's `COPY` takes
 * it as `*`, so here it can take more than Docker would. A source that leaves the
 * context, matches nothing, or takes a symbolic link, also through a folder on its way, is a problem.
 * Only `.dockerignore` in the context is read, not one named after the Dockerfile.
 */
export async function contextFiles(directory: string, dockerfile: Dockerfile, abortSignal: AbortSignal): Promise<ContextReading> {
	abortSignal.throwIfAborted()
	const copies = dockerfile.steps.flatMap((step) => (step.kind === 'copy' ? [step] : []))
	if (copies.length === 0) return { success: true, files: [] }
	const rules = await dockerignoreRules(directory, abortSignal)
	const context = contextOf(directory, rules, abortSignal)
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

/**
 * What the `COPY` source `source`, a pattern as the Dockerfile has it, matches in the build context
 * in `directory`, as paths in it, sorted, without what `.dockerignore` leaves out: the files and
 * folders it matches, as {@link contextFiles} matches them, but not what's in a folder it matches
 * too, nor the folder the pattern starts in, as `src/**` in Docker matches what's in `src`. So a
 * build can copy each one as a path, a name that starts with a `.` included.
 */
export async function copyPatternMatches(directory: string, source: string, abortSignal: AbortSignal): Promise<readonly string[]> {
	abortSignal.throwIfAborted()
	const context = contextOf(directory, await dockerignoreRules(directory, abortSignal), abortSignal)
	const relative = copySourcePath(source)
	const base = picomatch.scan(relative).base
	const reached = await reach(context, base)
	if ('problem' in reached) return []
	const isMatch = copyPatternMatcher(relative)
	const matched = new Set(
		reached.entries.filter((entry) => entry.relative !== base && isMatch(entry.relative)).map((entry) => entry.relative),
	)
	// A match in a folder that's matched too is copied with that folder.
	const inMatchedFolder = (match: string) =>
		folderPaths(match)
			.slice(0, -1)
			.some((folder) => matched.has(folder))
	const outermost = [...matched].filter((match) => !inMatchedFolder(match))
	return outermost.toSorted(byCodePoint)
}

/** What a walk of the context in `directory` goes by, with the `.dockerignore` rules read there. */
function contextOf(directory: string, rules: readonly string[], abortSignal: AbortSignal): Context {
	return { directory, ignore: createIgnore().add([...rules]), exceptions: exceptionsIn(rules), abortSignal }
}

/** What a walk of the context goes by. */
interface Context {
	readonly directory: string
	readonly ignore: Ignore
	/** The `.dockerignore` rules that take something back, such as `docs/README.md` for `!docs/README.md`, without the `!`. */
	readonly exceptions: readonly string[]
	readonly abortSignal: AbortSignal
}

type SourceFiles = { readonly files: readonly ContextFile[] } | { readonly problem: string }

/** The files one `COPY` source takes, walking only the folder it names or its pattern starts in. */
async function sourceFiles(context: Context, source: string): Promise<SourceFiles> {
	const relative = copySourcePath(source)
	if (leavesBuildContext(relative)) return { problem: 'leaves the build context.' }
	const pattern = isCopyPattern(relative)
	const reached = await reach(context, pattern ? picomatch.scan(relative).base : relative)
	if ('problem' in reached) return reached
	const taken = pattern ? matchedEntries(reached.entries, copyPatternMatcher(relative)) : reached.entries
	const [link] = taken.filter((entry) => entry.kind === 'link')
	if (link !== undefined) return { problem: linkProblem(link.relative) }
	const files = taken.flatMap((entry) =>
		entry.kind === 'file' ? [{ relative: entry.relative, absolute: entry.absolute, mode: entry.mode }] : [],
	)
	if (files.length === 0) return { problem: "matches no file that .dockerignore doesn't leave out." }
	return { files }
}

/** The entries a pattern matches, and what's in the folders it matches, at any depth. */
function matchedEntries(entries: readonly ContextEntry[], isMatch: (relative: string) => boolean): ContextEntry[] {
	const roots = new Set(entries.filter((entry) => isMatch(entry.relative)).map((entry) => entry.relative))
	return entries.filter((entry) => folderPaths(entry.relative).some((candidate) => roots.has(candidate)))
}

/** Each folder `relative` is in and then `relative` itself, such as `a`, `a/b` and `a/b/c`. */
function folderPaths(relative: string): string[] {
	const parts = relative.split('/')
	return parts.map((_part, index) => parts.slice(0, index + 1).join('/'))
}

/** Why a source that takes a symbolic link is refused. */
function linkProblem(relative: string): string {
	return `takes ${relative}, a symbolic link: copy what it points at, or leave it out in .dockerignore.`
}

type Reached = { readonly entries: readonly ContextEntry[] } | { readonly problem: string }

/**
 * The entries at `start` and under it, after checking each folder on the way there: one that is a
 * symbolic link is a problem, one that isn't there leaves nothing. `''` is the whole context.
 */
async function reach(context: Context, start: string): Promise<Reached> {
	const folders = start === '' ? [] : folderPaths(start)
	for (const [index, relative] of folders.entries()) {
		const status = await lstatIfThere(path.join(context.directory, relative))
		if (status === undefined) return { entries: [] }
		if (status.isSymbolicLink()) return { problem: linkProblem(relative) }
		if (!status.isDirectory()) {
			const isLast = index === folders.length - 1
			if (!isLast || !status.isFile() || context.ignore.ignores(relative)) return { entries: [] }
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
		else if (context.ignore.ignores(child)) continue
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
	if (!context.ignore.ignores(relative)) {
		entries.push({ kind: 'folder', relative })
		await walk(context, relative, entries)
		return
	}
	if (!context.exceptions.some((exception) => couldTakeBackIn(exception, relative))) return
	const inside: ContextEntry[] = []
	await walk(context, relative, inside)
	if (inside.length > 0) entries.push({ kind: 'folder', relative }, ...inside)
}

/** Whether an exception's pattern could match something in `folder`: its literal start is in it, or it in that. */
function couldTakeBackIn(exception: string, folder: string): boolean {
	const base = picomatch.scan(exception).base
	return base === '' || base === folder || under(base, folder) || under(folder, base)
}

/** A file in the context, with its mode as git keeps it: `0o755` when any execute bit is set, else `0o644`. */
function fileEntry(relative: string, absolute: string, mode: number): ContextEntry {
	return { kind: 'file', relative, absolute, mode: (mode & anyExecute) === 0 ? regularMode : executableMode }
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
		// A small file, read whole: the walk after it is what an abort has to stop.
		const text = await readFile(path.join(directory, dockerignoreFile), 'utf8')
		abortSignal.throwIfAborted()
		return text.split(/\r?\n/)
	} catch (error) {
		if (hasErrorCode(error, 'ENOENT')) return []
		throw error
	}
}

/** The rules that take something back that an earlier one left out, such as `!docs/README.md`, as paths in the context. */
function exceptionsIn(rules: readonly string[]): string[] {
	return rules.flatMap((rule) => {
		const trimmed = rule.trim()
		return trimmed.startsWith('!') ? [copySourcePath(trimmed.slice(1).trim())] : []
	})
}
