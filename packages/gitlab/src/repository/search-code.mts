import { tool, type Tool } from '@mesh-flow/core'
import type { z } from 'zod'
import { stubs } from '../stubs.mts'
import { searchCode, type CodeSearchResult } from '../tools/search-tools.mts'

/** What the code search takes: the words to look for, the project to look in, and how many lines to list. */
export type SearchCodeInput = Omit<z.input<typeof searchCode.input>, 'site'>

/**
 * The code search of the GitLab at `site`, which a connection hands out as its `searchCode`: see
 * `GitlabConnection.searchCode`. The agent gives the words; the site is the connection's.
 */
export function searchCodeOn(site: string): Tool<SearchCodeInput, CodeSearchResult> {
	return tool(searchCode.name, {
		description: `${searchCode.description}, on the GitLab at ${site}`,
		input: searchCode.input.omit({ site: true }),
		action: (input, context) => stubs.searchCode({ ...input, site }, context),
		describe: ({ query, repository }, result) => {
			const where = repository === undefined ? '' : ` in ${repository}`
			return result.searched ? `Searched the code${where} for ${query}` : `Couldn't search the code${where} for ${query}`
		},
	})
}
