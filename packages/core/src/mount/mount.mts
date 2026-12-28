import { fileURLToPath } from 'node:url'
import { toPrompt } from '../render/to-prompt.mts'
import type { SearchResult } from '../search/search-result.mts'
import { fileSearch, mountSearch, type FileSearchInput, type MountSearchInput } from '../search/search-tool.mts'
import type { Tool } from '../tool/tool.mts'

/** Marks a {@link Mount}, so the compiler can refuse one put in a prompt without `.path`, `.search` or `.content`. */
export const mountMarker: unique symbol = Symbol.for('mesh-flow.mount')

/**
 * A file or folder of the app's repository, packed with the app and read only in the sandbox. Made
 * by {@link mount}, or by importing a Markdown file ({@link MountedFile}).
 *
 * In a prompt it goes in by `.path`: the mount itself doesn't render, so every use says whether it
 * means the path or the content.
 */
export interface Mount {
	readonly kind: 'file' | 'folder'
	/**
	 * Where it is in the sandbox, absolute. A folder's ends in `/`. The path holds a hash of the
	 * content, so a loop that names it starts over when the content changes.
	 */
	readonly path: string
	readonly [mountMarker]: true
}

/** What {@link mount} gives: a mounted file or folder, and a tool to search it. */
export interface MountedPath extends Mount {
	/**
	 * Finds lines in the mounted files, or files by name: a tool for an agent, and a function for
	 * code. In a prompt it's named after the mount, such as `searchSchemas`, so two mounts of the
	 * same name can't share a loop.
	 *
	 * Input: `{ query?, files?, regex?, caseSensitive? }`, with `query`, `files` or both. `query` is
	 * plain text, matched line by line without looking at case, unless `regex` or `caseSensitive` say
	 * otherwise. `files` is a glob relative to the mounted folder, and isn't for a mounted file.
	 *
	 * @returns The matching lines, each with the line before and after, or the files when only
	 * `files` was given. Nothing found is a result with a `total` of 0. A long result is cut, and the
	 * whole of it is in the workspace file `fullResult`.
	 * @throws {ToolInputError} When the input doesn't fit: neither `query` nor `files`, a glob that
	 * leaves the folder, or a regular expression RE2 can't read. An agent gets it back to fix.
	 *
	 * @example
	 * An agent that searches when it needs to:
	 * ```ts
	 * const schemas = mount('../schemas')
	 *
	 * await developer.loop`Add the table from ${story}. Find the schemas it touches with ${schemas.search}.`
	 * ```
	 *
	 * @example
	 * A direct call from code:
	 * ```ts
	 * const tables = await schemas.search({
	 * 	query: 'CREATE TABLE',
	 * 	files: '*.sql',
	 * })
	 * console.log(tables.total, tables.files)
	 * ```
	 */
	readonly search: Tool<MountSearchInput, SearchResult>
}

/** An imported Markdown file: mounted like any other, and its text at hand in code. */
export interface MountedFile extends Mount {
	readonly kind: 'file'
	/** The text, with its relative links pointing at their mounts in the sandbox. */
	readonly content: string
	/**
	 * Finds lines in the file, each with the headings it falls under: a tool for an agent, and a
	 * function for code. In a prompt it's named after the file, such as `searchGuide`.
	 *
	 * Input: `{ query, regex?, caseSensitive? }`, as {@link MountedPath.search} takes them.
	 *
	 * @returns The matching lines, each with the line before and after and its `heading`.
	 * @throws {ToolInputError} When `query` is empty, or a regular expression RE2 can't read.
	 *
	 * @example
	 * An agent that looks things up instead of getting the whole file:
	 * ```ts
	 * import guide from '../prompts/guide.md'
	 *
	 * await developer.loop`Fix ${issue}. Look up how we work with ${guide.search}.`
	 * ```
	 *
	 * @example
	 * A direct call from code:
	 * ```ts
	 * const { hits } = await guide.search({ query: 'commit message' })
	 * ```
	 */
	readonly search: Tool<FileSearchInput, SearchResult>
}

/** What the build writes into a `mount` call: where the copy is, and for an imported file its text. */
export interface BuiltMount {
	readonly kind: 'file' | 'folder'
	/** The packed copy, next to the built entry file. */
	readonly location: URL
	/** Where it is in the app's repository, POSIX. `.` for the repository itself. */
	readonly source: string
	/** The file with the headings of its Markdown, when there are any: a `HeadingIndex` of `@mesh-flow/protocol`. */
	readonly headingsLocation?: URL | undefined
	/** An imported file's text, with each relative link as the URL of its packed copy. */
	readonly content?: readonly (string | URL)[]
}

/**
 * Mounts a file or folder of the app's repository in the sandbox, read only. The path is relative
 * to the file that calls `mount`, and has to be a string literal: `mesh-flow build` finds every
 * mount, packs it with the app, and fails on a path outside the app, one git ignores, or one that
 * isn't there. Ignored files inside a mounted folder are left out.
 *
 * ```ts
 * import { mount } from '@mesh-flow/core'
 * import guide from './prompts/guide.md'
 *
 * const schemas = mount('../schemas')
 *
 * await developer.loop`
 * 	${guide.content}
 * 	The schemas are in ${schemas.path}. Search them with ${schemas.search}.
 * `
 * ```
 *
 * For a copy the agent may change, use `workspace.copy`.
 *
 * @throws When the app wasn't built by `mesh-flow build`, which is what resolves the path.
 */
export const mount: (relative: string) => MountedPath = builtMount

/** {@link mount} as the build calls it, with what it packed. */
export function builtMount(relative: string, built: BuiltMount & Required<Pick<BuiltMount, 'content'>>): MountedFile
export function builtMount(relative: string, built?: BuiltMount): MountedPath
export function builtMount(relative: string, built?: BuiltMount): MountedPath | MountedFile {
	if (built === undefined) {
		throw new Error(`mount('${relative}') is resolved when the app is built: run it with mesh-flow build, dev or deploy.`)
	}
	const path = fileURLToPath(built.location)
	const refuse = () => {
		throw new Error(`A mount goes in a prompt by its .path or .search, or by .content for an imported file: ${path}`)
	}
	const target = {
		kind: built.kind,
		path,
		source: built.source,
		...(built.headingsLocation === undefined ? {} : { headingsFile: fileURLToPath(built.headingsLocation) }),
	}
	const shared = { path, [mountMarker]: true as const, [toPrompt]: refuse }
	if (built.content === undefined) return Object.freeze({ kind: built.kind, search: mountSearch(target), ...shared })
	// A URL's pathname is the absolute path, already encoded the way a Markdown link wants it.
	const content = built.content.map((part) => (typeof part === 'string' ? part : part.pathname)).join('')
	return Object.freeze({ kind: 'file' as const, content, search: fileSearch(target), ...shared })
}

/** Whether `value` is a {@link Mount}. */
export function isMount(value: unknown): value is Mount {
	return typeof value === 'object' && value !== null && mountMarker in value
}
