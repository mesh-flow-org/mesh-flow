import path from 'node:path'
import picomatch from 'picomatch'

/** Characters that make a `COPY` source a pattern rather than a path. */
const patternCharacters = /[*?[]/

/** How Docker matches a `COPY` pattern: names that start with a `.` too, and no braces, extglobs or negation. */
const patternOptions: picomatch.PicomatchOptions = { dot: true, nobrace: true, noextglob: true, nonegate: true }

/**
 * Whether a path in the build context, with `/` between folders, is what the `COPY` pattern
 * `pattern` (a {@link copySourcePath}) matches, as Docker matches it: `*`, `?` and `[...]` within
 * one name, also a name that starts with a `.`.
 */
export function copyPatternMatcher(pattern: string): (relative: string) => boolean {
	return picomatch(pattern, patternOptions)
}

/** Whether a `COPY` source is a pattern rather than one path. */
export function isCopyPattern(source: string): boolean {
	return patternCharacters.test(source)
}

/**
 * A `COPY` source as a path in the build context, with `/` between folders and none at either end,
 * as `docker build` reads it: `''` is the whole context, so `.`, `./` and `/` are too.
 */
export function copySourcePath(source: string): string {
	const normalized = path.posix.normalize(source.replace(/^\/+/, '') || '.').replace(/\/+$/, '')
	return normalized === '.' ? '' : normalized
}

/** Whether a {@link copySourcePath} leaves the build context, which a Docker build refuses. */
export function leavesBuildContext(relative: string): boolean {
	return relative === '..' || relative.startsWith('../')
}
