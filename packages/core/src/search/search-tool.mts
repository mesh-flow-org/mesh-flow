import { createHash } from 'node:crypto'
import path from 'node:path'
import picomatch from 'picomatch'
import { z } from 'zod'
import { findScope } from '../run/run-scope.mts'
import { specificationOf, tool, toolOf, type Tool } from '../tool/tool.mts'
import { workspaceFile } from '../workspace/workspace-file.mts'
import { lineMatcher, regexProblem } from './line-matcher.mts'
import { filesIn, searchFiles } from './search-files.mts'
import { searchResult, type Found, type SearchResult } from './search-result.mts'

/** What a file's `.search` takes. */
export interface FileSearchInput {
	/** What to look for, line by line: plain text, or a regular expression with `regex`. */
	readonly query: string
	/** Reads `query` as a regular expression, in RE2's syntax: no lookaround, no backreferences. Default: false. */
	readonly regex?: boolean | undefined
	/** Default: false. */
	readonly caseSensitive?: boolean | undefined
}

/** What a mount's `.search` takes: `query`, `files` or both. */
export interface MountSearchInput extends Partial<FileSearchInput> {
	/**
	 * A glob for the files to search, relative to the mounted folder, such as `**\/*.json`. One
	 * without a slash matches in subfolders too. Alone, it finds the files themselves. Not for a
	 * mounted file.
	 */
	readonly files?: string | undefined
}

/** A mounted file or folder to search. */
export interface SearchTarget {
	readonly kind: 'file' | 'folder'
	/** Where it is on disk, absolute. */
	readonly path: string
	/** Where it is in the app's repository, POSIX: what the tool is named after. */
	readonly source: string
}

const queryOption = z
	.string()
	.min(1)
	.regex(/^[^\r\n]*$/u, 'Lines are searched one by one, so it has to be a single line.')
	.describe('Text to look for in each line')
const regexOption = z.boolean().default(false).describe('Read query as an RE2 regular expression: no lookaround, no backreferences')
const caseSensitiveOption = z.boolean().default(false)
const filesOption = z
	.string()
	.min(1)
	.refine(
		(glob) => !path.posix.isAbsolute(glob) && !glob.split('/').includes('..'),
		'It has to stay inside the folder: no / at the start, and no .. in it.',
	)
	.describe('Glob for the files to search, relative to the folder, such as **/*.json. Without query, lists the files that match')

const FileSearch = z
	.strictObject({ query: queryOption, regex: regexOption, caseSensitive: caseSensitiveOption })
	.superRefine(refuseBadRegex)

const FolderSearch = z
	.strictObject({ query: queryOption.optional(), files: filesOption.optional(), regex: regexOption, caseSensitive: caseSensitiveOption })
	.superRefine((input, context) => {
		if (input.query === undefined && input.files === undefined) {
			context.addIssue({ code: 'custom', message: 'Give a query, files, or both.' })
		}
		refuseBadRegex(input, context)
	})

/** The folder in the workspace that keeps results too long for an agent. */
const resultsFolder = 'searches'

/** Hex digits of the hash that tells one search's kept result from another's. */
const searchHashLength = 12

/** The longest tool name every model provider accepts. */
const maxToolNameLength = 64

/** One tool per path, so mounting the same thing twice doesn't give a loop two tools with one name. */
const folderTools = new Map<string, Tool<MountSearchInput, SearchResult>>()
const fileTools = new Map<string, Tool<FileSearchInput, SearchResult>>()

/** The `.search` of what `mount` mounts, a folder or a file. */
export function mountSearch(target: SearchTarget): Tool<MountSearchInput, SearchResult> {
	// The same tool as the file's own: `files` isn't in its schema, so it's refused.
	if (target.kind === 'file') return toolOf(specificationOf(fileSearch(target)))
	const known = folderTools.get(target.path)
	if (known !== undefined) return known
	const name = searchToolName(target.source)
	const search = tool(name, {
		description: `Searches ${target.source}, the read-only folder ${target.path}, and its subfolders. Give query to find lines, files to find files by name, or both to search only some files.`,
		reads: target.path,
		input: FolderSearch,
		action: async (input, { abortSignal }) => {
			const files = await filesIn(target.path, fileFilter(input.files), abortSignal)
			const { query } = input
			const found: Found =
				query === undefined
					? { kind: 'files', files }
					: { kind: 'lines', hits: await searchFiles(files, lineMatcher({ ...input, query }), abortSignal) }
			return searchResult(found, keepIn(name, [target.path, input]))
		},
		describe: ({ query, files }, { total }) =>
			query === undefined
				? `Found ${String(total)} files for ${files ?? ''} in ${target.source}`
				: `Found ${String(total)} lines for ${query} in ${target.source}`,
	})
	folderTools.set(target.path, search)
	return search
}

/** The `.search` of an imported Markdown file. */
export function fileSearch(target: SearchTarget): Tool<FileSearchInput, SearchResult> {
	const known = fileTools.get(target.path)
	if (known !== undefined) return known
	const name = searchToolName(target.source)
	const search = tool(name, {
		description: `Searches ${target.source}, the read-only file ${target.path}, for lines with query.`,
		reads: target.path,
		input: FileSearch,
		action: async (input, { abortSignal }) => {
			const hits = await searchFiles([target.path], lineMatcher(input), abortSignal)
			return searchResult({ kind: 'lines', hits }, keepIn(name, [target.path, input]))
		},
		describe: ({ query }, { total }) => `Found ${String(total)} lines for ${query} in ${target.source}`,
	})
	fileTools.set(target.path, search)
	return search
}

/** `search` and the name of the file or folder without its extension: `searchApiSchemas` for `docs/api-schemas/`. */
export function searchToolName(source: string): string {
	const words = path.posix
		.parse(source)
		.name.split(/[^A-Za-z\d]+/u)
		.filter((word) => word !== '')
		.map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
	// The whole repository, or a name without a letter or digit a tool's name can hold.
	return words.length === 0 ? 'searchMount' : `search${words.join('')}`.slice(0, maxToolNameLength)
}

function refuseBadRegex(input: { readonly query?: string | undefined; readonly regex: boolean }, context: z.RefinementCtx): void {
	if (!input.regex || input.query === undefined) return
	const problem = regexProblem(input.query)
	if (problem !== undefined) context.addIssue({ code: 'custom', path: ['query'], message: `Not an RE2 regular expression: ${problem}` })
}

/** Takes the paths `glob` matches, hidden files too, or every path without one. */
function fileFilter(glob: string | undefined): (relative: string) => boolean {
	return glob === undefined ? () => true : picomatch(glob, { basename: true, dot: true })
}

/** Keeps a search's full text in the run's workspace, under a name of its own, so a rerun writes the same file. */
function keepIn(name: string, search: unknown): (text: string) => Promise<string | undefined> {
	return async (text) => {
		if (findScope() === undefined) return undefined
		const hash = createHash('sha256').update(JSON.stringify(search)).digest('hex').slice(0, searchHashLength)
		const file = workspaceFile(`${resultsFolder}/${name}-${hash}.txt`)
		await file.write(text)
		return file.location()
	}
}
