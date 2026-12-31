import { stat } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { counted } from '../render/counted.mts'
import { currentScope } from '../run/run-scope.mts'
import { tool, type Tool } from '../tool/tool.mts'
import { fileFilter } from './file-filter.mts'
import { lineMatcher } from './line-matcher.mts'
import { filesIn, searchFiles } from './search-files.mts'
import { searchResult, type Found, type SearchResult } from './search-result.mts'
import { FolderSearchFields, fullResultWriter, refuseBadFolderSearch, type MountSearchInput } from './search-tool.mts'

/** Folders the search never walks into: what a repository keeps for git and for its packages. */
const skippedFolders: ReadonlySet<string> = new Set(['.git', 'node_modules'])

/** What `searchFolder` takes: a mount's search, and the folder to search. */
export interface WorkspaceSearchInput extends MountSearchInput {
	/** The folder to search, absolute or relative to the workspace. Default: the workspace. */
	readonly folder?: string | undefined
}

const WorkspaceSearch = FolderSearchFields.extend({
	folder: z
		.string()
		.min(1)
		.optional()
		.describe('The folder to search, absolute or relative to the workspace, such as a checkout. Default: the workspace'),
}).superRefine(refuseBadFolderSearch)

/**
 * What every agent finds files and lines with, instead of `find` and `grep` in a shell: a folder and
 * its subfolders, the workspace by default. It leaves out `.git` and `node_modules` folders. A
 * folder that isn't there is a result the agent reads, not a failure. Every loop has it; code calls
 * it as `searchFolder` from `@mesh-flow/core`:
 *
 * ```ts
 * const tests = await searchFolder({
 * 	folder: repository.path,
 * 	files: '*.test.mts',
 * })
 * ```
 */
export const workspaceSearch: Tool<WorkspaceSearchInput, SearchResult | string> = tool('searchFolder', {
	description:
		'Searches a folder and its subfolders, the workspace by default, leaving out .git and node_modules. Give query to find lines, files to find files by name, or both to search only some files.',
	input: WorkspaceSearch,
	action: async (input, { abortSignal }): Promise<SearchResult | string> => {
		const folder = path.resolve(currentScope('Searching the workspace').run.workspace, input.folder ?? '.')
		if (!(await isFolder(folder))) return `${folder} isn't a folder.`
		const files = await filesIn(folder, input.files === undefined ? () => true : fileFilter(input.files), abortSignal, skippedFolders)
		const { query } = input
		const found: Found =
			query === undefined
				? { kind: 'files', files }
				: { kind: 'lines', ...(await searchFiles({ files, match: lineMatcher({ ...input, query }), headingsOf: () => [] }, abortSignal)) }
		return searchResult(found, fullResultWriter('searchFolder', [folder, input]))
	},
	describe: ({ query, files, folder }, output) => {
		const where = folder ?? 'the workspace'
		if (typeof output === 'string') return `No folder ${where}`
		return query === undefined
			? `Found ${counted(output.total, 'file')} for ${files ?? ''} in ${where}`
			: `Found ${counted(output.total, 'line')} for ${query} in ${where}`
	},
})

async function isFolder(folder: string): Promise<boolean> {
	const found = await stat(folder).catch((error: unknown) => {
		if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return undefined
		throw error
	})
	return found?.isDirectory() ?? false
}
