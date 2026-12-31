import { createHash, randomUUID } from 'node:crypto'
import { rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { counted } from '../render/counted.mts'
import { findScope } from '../run/run-scope.mts'
import { toPosix } from '../run/to-posix.mts'
import { maxToolNameLength, specificationOf, tool, toolOf, type Tool } from '../tool/tool.mts'
import { workspaceFile } from '../workspace/workspace-file.mts'
import { fileFilter } from './file-filter.mts'
import { lineMatcher, type LineMatcher } from './line-matcher.mts'
import { mountHeadings } from './mount-headings.mts'
import { oncePerKey } from './once-per-key.mts'
import { filesIn, searchFiles, type SearchedFiles } from './search-files.mts'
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
	 * A glob for the files to search, relative to the mounted folder, such as `**\/*.json`: `*`, `**`,
	 * `?`, `{a,b}` and `[abc]`. One without a slash matches in subfolders too. Alone, it finds the
	 * files themselves. Not for a mounted file.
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
	/** The file with the headings of its Markdown, absolute, when there are any. */
	readonly headingsFile?: string
}

/** The longest `query` or `files`. Longer ones aren't searches, and take long to read. */
const maxPatternLength = 1000

const queryOption = z
	.string()
	.min(1)
	.max(maxPatternLength, { abort: true })
	.regex(/^[^\r\n]*$/u, 'Lines are searched one by one, so it has to be a single line.')
	.describe('Text to look for in each line')
const regexOption = z.boolean().default(false).describe('Read query as an RE2 regular expression: no lookaround, no backreferences')
const caseSensitiveOption = z.boolean().default(false)
const filesOption = z
	.string()
	.min(1)
	.max(maxPatternLength, { abort: true })
	.describe(
		'Glob for the files to search, relative to the folder, such as **/*.json. Takes *, **, ?, {a,b} and [abc]; without a slash it matches in subfolders too. Without query, lists the files that match',
	)
	.superRefine((glob, context) => {
		const problem = problemOf(() => fileFilter(glob))
		if (problem !== undefined) context.addIssue({ code: 'custom', message: problem })
	})

const FileSearch = z
	.strictObject({ query: queryOption, regex: regexOption, caseSensitive: caseSensitiveOption })
	.superRefine(refuseBadRegex)

/** The fields of a folder's search, to extend before {@link refuseBadFolderSearch} checks them. */
export const FolderSearchFields = z.strictObject({
	query: queryOption.optional(),
	files: filesOption.optional(),
	regex: regexOption,
	caseSensitive: caseSensitiveOption,
})

const FolderSearch = FolderSearchFields.superRefine(refuseBadFolderSearch)

/** The folder in the workspace that keeps results too long for an agent. */
const resultsFolder = 'searches'

/** Hex digits of the hash that tells one search's kept result from another's. */
const searchHashLength = 12

/** One tool per path, so mounting the same thing twice doesn't give a loop two tools with one name. */
const folderTool = oncePerKey<Tool<MountSearchInput, SearchResult>>()
const fileTool = oncePerKey<Tool<FileSearchInput, SearchResult>>()

/** The `.search` of what `mount` mounts, a folder or a file. */
export function mountSearch(target: SearchTarget): Tool<MountSearchInput, SearchResult> {
	if (target.kind === 'folder') return folderTool(target.path, () => makeFolderSearch(target))
	// The file's own tool, wrapped again only to type it as a mount's. It shares the specification, so
	// a loop with both has one tool. `files` isn't in the schema, so it's refused.
	return toolOf(specificationOf(fileSearch(target)))
}

/** The `.search` of an imported Markdown file. */
export function fileSearch(target: SearchTarget): Tool<FileSearchInput, SearchResult> {
	return fileTool(target.path, () => makeFileSearch(target))
}

function makeFolderSearch(target: SearchTarget): Tool<MountSearchInput, SearchResult> {
	const name = searchToolName(target)
	return tool(name, {
		description: `Searches ${target.source}, the read-only folder ${target.path}, and its subfolders. Give query to find lines, files to find files by name, or both to search only some files.`,
		reads: target.path,
		input: FolderSearch,
		action: async (input, { abortSignal }) => {
			const files = await filesIn(target.path, input.files === undefined ? () => true : fileFilter(input.files), abortSignal)
			const { query } = input
			const found: Found =
				query === undefined
					? { kind: 'files', files }
					: { kind: 'lines', ...(await searchTarget(target, files, lineMatcher({ ...input, query }), abortSignal)) }
			return searchResult(found, fullResultWriter(name, [target.path, input]))
		},
		describe: ({ query, files }, { total }) =>
			query === undefined
				? `Found ${counted(total, 'file')} for ${files ?? ''} in ${target.source}`
				: `Found ${counted(total, 'line')} for ${query} in ${target.source}`,
	})
}

function makeFileSearch(target: SearchTarget): Tool<FileSearchInput, SearchResult> {
	const name = searchToolName(target)
	return tool(name, {
		description: `Searches ${target.source}, the read-only file ${target.path}, for lines with query.`,
		reads: target.path,
		input: FileSearch,
		action: async (input, { abortSignal }) => {
			const searched = await searchTarget(target, [target.path], lineMatcher(input), abortSignal)
			return searchResult({ kind: 'lines', ...searched }, fullResultWriter(name, [target.path, input]))
		},
		describe: ({ query }, { total }) => `Found ${counted(total, 'line')} for ${query} in ${target.source}`,
	})
}

async function searchTarget(
	target: SearchTarget,
	files: readonly string[],
	match: LineMatcher,
	abortSignal: AbortSignal,
): Promise<SearchedFiles> {
	const headings = await mountHeadings(target.headingsFile, abortSignal)
	const headingsOf = (file: string) => headings.get(toPosix(path.relative(target.path, file))) ?? []
	return searchFiles({ files, match, headingsOf }, abortSignal)
}

/** `search` and the name of the folder, or of the file without its extension: `searchApiSchemas` for `docs/api-schemas/`. */
export function searchToolName({ kind, source }: Pick<SearchTarget, 'kind' | 'source'>): string {
	// A dot in a folder's name starts no extension: `api.v1` and `api.v2` are two names.
	const { name, base } = path.posix.parse(source)
	const words = (kind === 'file' ? name : base)
		.split(/[^A-Za-z\d]+/u)
		.filter((word) => word !== '')
		.map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
	// The whole repository, or a name without a letter or digit a tool's name can hold.
	return words.length === 0 ? 'searchMount' : `search${words.join('')}`.slice(0, maxToolNameLength)
}

/** Refuses a folder's search without `query` and `files`, or with a regular expression RE2 can't read. */
export function refuseBadFolderSearch(input: z.output<typeof FolderSearchFields>, context: z.RefinementCtx): void {
	if (input.query === undefined && input.files === undefined) {
		context.addIssue({ code: 'custom', message: 'Give a query, files, or both.' })
	}
	refuseBadRegex(input, context)
}

function refuseBadRegex(
	input: { readonly query?: string | undefined; readonly regex: boolean; readonly caseSensitive: boolean },
	context: z.RefinementCtx,
): void {
	const { query, regex, caseSensitive } = input
	if (!regex || query === undefined) return
	const problem = problemOf(() => lineMatcher({ query, regex, caseSensitive }))
	if (problem !== undefined)
		context.addIssue({ code: 'custom', path: ['query'], message: `Not a usable RE2 regular expression: ${problem}` })
}

/** Why a pattern can't be read, or nothing when it can. */
function problemOf(read: () => unknown): string | undefined {
	try {
		read()
		return undefined
	} catch (error) {
		return error instanceof Error ? error.message : String(error)
	}
}

/**
 * Makes the function that keeps a search's full text in the run's workspace, under a name of its
 * own, so a rerun writes the same file. It's moved into place, so an agent never reads one half
 * written by another loop.
 */
export function fullResultWriter(toolName: string, search: unknown): (text: string) => Promise<string | undefined> {
	return async (text) => {
		if (findScope() === undefined) return undefined
		const hash = createHash('sha256').update(JSON.stringify(search)).digest('hex').slice(0, searchHashLength)
		const location = workspaceFile(`${resultsFolder}/${toolName}-${hash}.txt`).location()
		const partial = workspaceFile(`${resultsFolder}/${toolName}-${hash}.${randomUUID()}.partial`)
		try {
			await partial.write(text)
			await rename(partial.location(), location)
		} finally {
			// Gone already, unless one of the two failed.
			await rm(partial.location(), { force: true })
		}
		return location
	}
}
