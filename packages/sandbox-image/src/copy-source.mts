import path from 'node:path'
import { dockerPatternMatcher } from './docker-pattern.mts'

/** Characters that make a `COPY` source a pattern rather than a path. An escape is refused before. */
const copyPatternCharacters = /[*?[]/

/**
 * Whether a path in the build context, with `/` between folders, is what the `COPY` pattern
 * `pattern` (a {@link copySourcePath}) matches: `*`, `?` and classes such as `[a-z]` within one
 * name, also one that starts with a `.`, and a `**` that is a whole name of its own across folders.
 * `undefined` when it isn't a pattern.
 */
export function copyPatternMatcher(pattern: string): ((relative: string) => boolean) | undefined {
	// Docker reads any other ** in a COPY as one *.
	const names = pattern.split('/').map((name) => (name === '**' ? name : name.replace(/\*+/g, '*')))
	return dockerPatternMatcher(names.join('/'))
}

/** Whether a `COPY` source is a pattern rather than one path. */
export function isCopyPattern(source: string): boolean {
	return copyPatternCharacters.test(source)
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
