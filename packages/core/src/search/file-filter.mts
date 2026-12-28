import globToRegExp from 'glob-to-regexp'
import { RE2JS } from 're2js'

/** Whether a file is searched, by its path in the mounted folder, POSIX. */
export type FileFilter = (relative: string) => boolean

/** A glob that leaves the folder: an absolute one, or one with `..` as a folder in it, also inside braces. */
const outside = /^\/|(?:^|[/{,])\.\.(?:[/},]|$)/u

/**
 * What other tools read and this one doesn't, and what would silently find less than it says:
 * negation (`!a`, `[!a]`), groups such as `+(a|b)`, ranges such as `{1..3}`, braces in braces,
 * escapes, and `**` that isn't a folder of its own.
 */
const unsupported = /^!|\[[!^]|[@+*?!]\(|\{[^}]*(?:\{|\.\.)|\\|[^/]\*\*|\*\*[^/]/u

/** A set of characters such as `[a?]`, where `?` is itself, or a `?` for any character. */
const setOrAnyCharacter = /\[[^\]]*\]|\?/gu

/** Stands for `?` during the translation, which would let it match a slash. A private character, so no path has it. */
const anyCharacter = '\u{E000}'

/**
 * Takes the files `glob` matches: `*` and `?` in a name, `**` for any folders, `{a,b}` and `[abc]`.
 * One without a slash matches in every folder, so `./*.sql` is only the top one. Hidden files
 * count. Like a query it runs on RE2, so a glob can't hang the run either.
 *
 * @throws When `glob` leaves the folder, or can't be read.
 */
export function fileFilter(glob: string): FileFilter {
	if (outside.test(glob)) throw new Error('It has to stay inside the folder: no / at the start, and no .. in it.')
	if (unsupported.test(glob)) {
		throw new Error('It takes *, ** between slashes, ?, {a,b} and [abc], and has no escapes and no way to leave files out.')
	}
	const inFolder = glob.includes('/') ? glob.replace(/^(?:\.\/)+/u, '') : `**/${glob}`
	const marked = inFolder.replaceAll(setOrAnyCharacter, (part) => (part === '?' ? anyCharacter : part))
	const { source } = globToRegExp(marked, { extended: true, globstar: true })
	const pattern = RE2JS.compile(source.replaceAll(anyCharacter, '[^/]'))
	return (relative) => pattern.test(relative)
}
