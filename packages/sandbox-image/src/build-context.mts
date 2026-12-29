import { foldersAndSelf } from './context-path.mts'
import { linkProblem, reach, type Context, type ContextEntry } from './context-walk.mts'
import { copyPatternMatcher, copySourcePath, isCopyPattern, leavesBuildContext } from './copy-source.mts'
import { patternRule, patternStart } from './docker-pattern.mts'
import type { Dockerfile } from './dockerfile.mts'
import { dockerignoreFile, readDockerignore } from './dockerignore.mts'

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

/** What {@link contextFiles} finds: the files, or what's wrong, each with its line, and in which file that is. */
export type ContextReading =
	| { readonly success: true; readonly files: readonly ContextFile[] }
	| { readonly success: false; readonly file: 'Dockerfile' | '.dockerignore'; readonly problems: readonly string[] }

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
	const ignoring = await readDockerignore(directory, abortSignal)
	if (!ignoring.success) return { ...ignoring, file: dockerignoreFile }
	const context: Context = { directory, dockerignore: ignoring.dockerignore, abortSignal }
	const problems: string[] = []
	const files = new Map<string, ContextFile>()
	for (const step of copies) {
		for (const source of step.sources) {
			const taken = await sourceFiles(context, source)
			if ('problem' in taken) problems.push(`line ${String(step.line)}: COPY ${source} ${taken.problem}`)
			else for (const file of taken.files) files.set(file.relative, file)
		}
	}
	if (problems.length > 0) return { success: false, file: 'Dockerfile', problems }
	return { success: true, files: [...files.values()].toSorted((left, right) => byCodeUnits(left.relative, right.relative)) }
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
	const relative = copySourcePath(source)
	const isMatch = copyPatternMatcher(relative)
	const ignoring = await readDockerignore(directory, abortSignal)
	if (isMatch === undefined || !ignoring.success) return []
	const base = patternStart(relative)
	const reached = await reach({ directory, dockerignore: ignoring.dockerignore, abortSignal }, base)
	if ('problem' in reached) return []
	const matched = new Set(
		reached.entries.filter((entry) => entry.relative !== base && isMatch(entry.relative)).map((entry) => entry.relative),
	)
	// A match in a folder that's matched too is copied with that folder.
	const inMatchedFolder = (match: string) =>
		foldersAndSelf(match)
			.slice(0, -1)
			.some((folder) => matched.has(folder))
	const outermost = [...matched].filter((match) => !inMatchedFolder(match))
	return outermost.toSorted(byCodeUnits)
}

type SourceFiles = { readonly files: readonly ContextFile[] } | { readonly problem: string }

/** The files one `COPY` source takes, walking only the folder it names or its pattern starts in. */
async function sourceFiles(context: Context, source: string): Promise<SourceFiles> {
	const relative = copySourcePath(source)
	if (leavesBuildContext(relative)) return { problem: 'leaves the build context.' }
	const isPattern = isCopyPattern(relative)
	const isMatch = isPattern ? copyPatternMatcher(relative) : undefined
	if (isPattern && isMatch === undefined) return { problem: `isn't a pattern: ${patternRule}.` }
	const reached = await reach(context, isPattern ? patternStart(relative) : relative)
	if ('problem' in reached) return reached
	const taken = isMatch === undefined ? reached.entries : matchedEntries(reached.entries, isMatch)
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
	return entries.filter((entry) => foldersAndSelf(entry.relative).some((candidate) => roots.has(candidate)))
}

/** Orders two strings by their UTF-16 code units: the same on every machine, unlike a comparison by its locale. */
function byCodeUnits(left: string, right: string): number {
	if (left === right) return 0
	return left < right ? -1 : 1
}
