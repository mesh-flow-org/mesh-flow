import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { dockerPatternMatcher, patternStart } from './docker-pattern.mts'
import { foldersAndSelf, isInFolder } from './context-path.mts'
import { hasErrorCode } from './has-error-code.mts'

/** The file in the build context that leaves files out of it, as `docker build` reads it. */
const dockerignoreFile = '.dockerignore'

/** What starts a rule that takes back what an earlier rule left out. */
const exceptionMark = '!'

/** What a build context leaves out. */
export interface Dockerignore {
	/** Whether the file or folder `relative`, a path in the context, is left out. */
	readonly leavesOut: (relative: string) => boolean
	/** Whether a rule could take back something in the folder `folder`, when that is left out. */
	readonly couldTakeBackIn: (folder: string) => boolean
}

/** What {@link readDockerignore} makes of the file, or each rule that isn't one. */
export type DockerignoreReading =
	| { readonly success: true; readonly dockerignore: Dockerignore }
	| { readonly success: false; readonly problems: readonly string[] }

/** One rule: what it matches, and whether it takes that back rather than leaves it out. */
interface Rule {
	readonly pattern: string
	readonly isException: boolean
	readonly matches: (relative: string) => boolean
}

/** The `.dockerignore` of the build context in `directory`, which leaves out nothing when it isn't there. */
export async function readDockerignore(directory: string, abortSignal: AbortSignal): Promise<DockerignoreReading> {
	const text = await textIfThere(path.join(directory, dockerignoreFile))
	abortSignal.throwIfAborted()
	return parseDockerignore(text)
}

/**
 * What the text of a `.dockerignore` leaves out, as Docker reads it on Linux: a path is left out
 * when the last rule that matches it, or a folder it's in, isn't an exception.
 */
export function parseDockerignore(text: string): DockerignoreReading {
	const problems: string[] = []
	const rules: Rule[] = []
	for (const [index, line] of text
		.replace(/^\uFEFF/, '')
		.split(/\r?\n/)
		.entries()) {
		const written = line.trim()
		if (line.startsWith('#') || written === '') continue
		const isException = written.startsWith(exceptionMark)
		const pattern = rulePattern(isException ? written.slice(exceptionMark.length) : written)
		const matches = pattern === '' ? undefined : dockerPatternMatcher(pattern)
		if (matches === undefined) problems.push(`${dockerignoreFile}, line ${String(index + 1)}: ${written} isn't a pattern.`)
		else rules.push({ pattern, isException, matches })
	}
	if (problems.length > 0) return { success: false, problems }
	return { success: true, dockerignore: { leavesOut: (relative) => leavesOut(rules, relative), couldTakeBackIn: couldTakeBackIn(rules) } }
}

/** A rule's pattern as a path in the context: without a `/` at either end, `.` and `..` folded away. */
function rulePattern(written: string): string {
	const pattern = written.trim()
	if (pattern === '') return ''
	return path.posix
		.normalize(pattern)
		.replace(/(?<=.)\/$/, '')
		.replace(/^\/(?=.)/, '')
}

/** Whether the last of `rules` that matches `relative`, or a folder it's in, leaves it out. */
function leavesOut(rules: readonly Rule[], relative: string): boolean {
	const candidates = foldersAndSelf(relative)
	const last = rules.findLast((rule) => candidates.some((candidate) => rule.matches(candidate)))
	return last !== undefined && !last.isException
}

/** Whether an exception's pattern could match something in a folder: its start is in it, or it in that. */
function couldTakeBackIn(rules: readonly Rule[]): Dockerignore['couldTakeBackIn'] {
	const starts = rules.filter((rule) => rule.isException).map((rule) => patternStart(rule.pattern))
	return (folder) => starts.some((start) => isInFolder(start, folder) || isInFolder(folder, start))
}

/** The text of `file`, a small one, read whole, or `''` when it isn't there. */
async function textIfThere(file: string): Promise<string> {
	try {
		return await readFile(file, 'utf8')
	} catch (error) {
		if (hasErrorCode(error, 'ENOENT')) return ''
		throw error
	}
}
