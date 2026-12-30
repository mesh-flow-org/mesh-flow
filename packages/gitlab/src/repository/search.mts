import { tool, type Tool } from '@mesh-flow/core'
import type { z } from 'zod'
import { stubs } from '../stubs.mts'
import { searchRepositories } from '../tools/search-tools.mts'

/** What the search takes: the words to look for, and how many projects to list. */
export type SearchInput = Omit<z.input<typeof searchRepositories.input>, 'site'>

/** What the search finds: the projects, and whether more match. */
export type SearchOutput = z.output<typeof searchRepositories.output>

/**
 * The project search of the GitLab at `site`, which a connection hands out as its
 * `searchRepositories`: see `GitlabConnection.searchRepositories`. The agent gives the words; the
 * site is the connection's.
 */
export function searchOn(site: string): Tool<SearchInput, SearchOutput> {
	return tool(searchRepositories.name, {
		description: `${searchRepositories.description}, on the GitLab at ${site}`,
		input: searchRepositories.input.omit({ site: true }),
		action: (input, context) => stubs.searchRepositories({ ...input, site }, context),
	})
}
