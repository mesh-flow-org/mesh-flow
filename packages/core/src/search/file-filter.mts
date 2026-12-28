import globToRegExp from 'glob-to-regexp'
import { RE2JS } from 're2js'

/** Whether a file is searched, by its path in the mounted folder, POSIX. */
export type FileFilter = (relative: string) => boolean

/**
 * What other tools read and this one doesn't, and what would silently find less than it says: "not",
 * groups such as `+(a|b)`, braces in braces, and `**` that isn't a folder of its own.
 */
const unsupported = /^!|\[[!^]|[@+*?!]\(|\{[^}]*\{|[^/]\*\*|\*\*[^/]/u

/**
 * Takes the files `glob` matches: `*` and `?` in a name, `**` for any folders, `{a,b}` and `[abc]`.
 * One without a slash matches in every folder, so `./*.sql` is only the top one. Hidden files count. Like a query it runs on RE2, so
 * a glob can't hang the run either.
 *
 * @throws When `glob` leaves the folder, or can't be read.
 */
export function fileFilter(glob: string): FileFilter {
	if (glob.startsWith('/') || /(?:^|[/{,])\.\.(?:[/},]|$)/u.test(glob)) {
		throw new Error('It has to stay inside the folder: no / at the start, and no .. in it.')
	}
	if (unsupported.test(glob)) throw new Error('It takes *, ** between slashes, ?, {a,b} and [abc], and has no way to leave files out.')
	const inFolder = glob.replace(/^(?:\.\/)+/u, '')
	const anywhere = glob.includes('/') ? inFolder : `**/${glob}`
	const pattern = RE2JS.compile(globToRegExp(anywhere, { extended: true, globstar: true }).source)
	return (relative) => pattern.test(relative)
}
