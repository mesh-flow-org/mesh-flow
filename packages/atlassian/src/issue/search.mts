import { tool, type Tool } from '@mesh-flow/core'
import type { z } from 'zod'
import { stubs } from '../stubs.mts'
import { searchIssues } from '../tools/issue-search-tools.mts'

/** What the search takes: the JQL, and how many issues to list. */
export type IssueSearchInput = Omit<z.input<typeof searchIssues.input>, 'site'>

/** What the search finds: the issues, and whether more match. */
export type IssueSearchOutput = z.output<typeof searchIssues.output>

/**
 * The JQL search of the Jira at `site`, which a connection hands out as its `search`: see
 * `JiraConnection.search`. The agent gives the query; the site is the connection's.
 */
export function searchOn(site: string): Tool<IssueSearchInput, IssueSearchOutput> {
	return tool(searchIssues.name, {
		description: `${searchIssues.description} The issues are on the Jira at ${site}.`,
		input: searchIssues.input.omit({ site: true }),
		action: (input, context) => stubs.searchIssues({ ...input, site }, context),
	})
}
