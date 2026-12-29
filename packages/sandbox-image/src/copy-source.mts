import path from 'node:path'

/** Characters that make a `COPY` source a pattern rather than a path. */
const patternCharacters = /[*?[]/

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
