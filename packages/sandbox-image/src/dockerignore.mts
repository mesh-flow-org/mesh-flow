import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { foldersAndSelf, isInFolder } from './context-path.mts'
import { dockerPatternMatcher, patternRule, patternStart } from './docker-pattern.mts'
import { hasErrorCode } from './has-error-code.mts'

/** The file in the build context that leaves files out of it, as `docker build` reads it. */
export const dockerignoreFile = '.dockerignore'

/** What starts a rule that takes back what an earlier rule left out. */
const exceptionMark = '!'

/** A rule that is `**` and then plain text, which isn't a folder. */
const endingRule = /^\*\*([^/*?[\]\\][^*?[\]\\]*)$/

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
	const content = await contentIfThere(path.join(directory, dockerignoreFile))
	abortSignal.throwIfAborted()
	return parseDockerignore(content)
}

/**
 * What the `content` of a `.dockerignore` leaves out, as Docker reads it on Linux: the last rule that
 * matches a path, or a folder it's in, decides, and an exception only takes back what an earlier rule
 * leaves out. So `!config` after `*.env` takes back nothing in `config`, which isn't left out itself.
 */
export function parseDockerignore(content: string): DockerignoreReading {
	const problems: string[] = []
	const rules: Rule[] = []
	for (const [index, line] of content
		.replace(/^\uFEFF/, '')
		.split(/\r?\n/)
		.entries()) {
		const written = line.trim()
		if (line.startsWith('#') || written === '') continue
		const isException = written.startsWith(exceptionMark)
		const pattern = rulePattern(isException ? written.slice(exceptionMark.length) : written)
		const matches = ruleMatcher(pattern)
		const place = `line ${String(index + 1)}`
		if (isException && (pattern === '' || pattern === '/'))
			problems.push(`${place}: ${written} takes nothing back: name a path after the !.`)
		else if (matches === undefined) problems.push(`${place}: ${written} isn't a pattern: ${patternRule}.`)
		else rules.push({ pattern, isException, matches })
	}
	if (problems.length > 0) return { success: false, problems }
	return { success: true, dockerignore: { leavesOut: leavesOut(rules), couldTakeBackIn: couldTakeBackIn(rules) } }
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

/**
 * What a rule's pattern matches: what {@link dockerPatternMatcher} says, but for one that is `**` and
 * plain text, such as `**.env`. Docker matches every path that ends in that text, at any depth.
 */
function ruleMatcher(pattern: string): Rule['matches'] | undefined {
	const [, ending] = endingRule.exec(pattern) ?? []
	return ending === undefined ? dockerPatternMatcher(pattern) : (relative) => relative.endsWith(ending)
}

/**
 * Whether `rules` leave a path out. Asked for each folder it's in first, as Docker walks a context: a
 * rule that matched a folder counts for what's in it, and an exception is only looked at for what is
 * left out by then, any other rule only for what isn't.
 */
function leavesOut(rules: readonly Rule[]): Dockerignore['leavesOut'] {
	return (relative) => {
		const matched = new Set<Rule>()
		let isLeftOut = false
		for (const candidate of foldersAndSelf(relative)) {
			// Decided afresh for each folder, from the rules that matched so far.
			isLeftOut = false
			for (const rule of rules) {
				if (rule.isException === isLeftOut && rule.matches(candidate)) matched.add(rule)
				if (matched.has(rule)) isLeftOut = !rule.isException
			}
		}
		return isLeftOut
	}
}

/** Whether an exception's pattern could match something in a folder: its start is in it, or it in that. */
function couldTakeBackIn(rules: readonly Rule[]): Dockerignore['couldTakeBackIn'] {
	const starts = rules.filter((rule) => rule.isException).map((rule) => patternStart(rule.pattern))
	return (folder) => starts.some((start) => isInFolder(start, folder) || isInFolder(folder, start))
}

/** The content of `file`, a small one, read whole, or `''` when it isn't there. */
async function contentIfThere(file: string): Promise<string> {
	try {
		return await readFile(file, 'utf8')
	} catch (error) {
		if (hasErrorCode(error, 'ENOENT')) return ''
		throw error
	}
}
