/**
 * The Atlassian connector, as workflow code uses it: `jira.connect({ url })` gives a connection to a
 * Jira, with functions for code (`collect`, `comment`, `transition`) and tools for agents (`search`,
 * `dump`); `confluence.connect({ url })` gives one to a Confluence, with `collect` for code and
 * `search` and `dump` for agents. Cloud and Data Center alike, several sites in one app if need be.
 * Whatever needs a token runs on the host, through the gateway; the sandbox never has it.
 *
 * Every call also fails, saying what to set, when its site's credentials aren't set on the host:
 * `atlassian/<site>/email` and `atlassian/<site>/token` for an Atlassian Cloud site, or
 * `atlassian/<site>/token` for a Data Center site.
 *
 * @module
 */
export * as confluence from '../confluence.mts'
export * as jira from '../jira.mts'
export { JiraIssueParameters, type IssueReference, type JiraIssue } from '../issue/issue.mts'
export type { ConfluencePage } from '../page/page.mts'
export type { PageReference } from '../page/page-reference.mts'
