/**
 * The Atlassian connector, as workflow code uses it: `atlassian.cloud({ jira, confluence })` gives a
 * connection to an organization's Jira and Confluence on Atlassian Cloud. Its `jira` has functions
 * for code (`collect`, `comment`, `transition`) and tools for agents (`search`, `dump`); its
 * `confluence` has `collect` for code and `search` and `dump` for agents. Whatever needs a token
 * runs on the host, through the gateway; the sandbox never has it.
 *
 * Every call also fails, saying what to set, when the Atlassian account's email and API token
 * (`atlassian/cloud/email`, `atlassian/cloud/token`) aren't set on the host.
 *
 * @module
 */
export * as atlassian from '../atlassian.mts'
export * as confluence from '../confluence.mts'
export * as jira from '../jira.mts'
export { JiraIssueParameters, type IssueReference, type JiraIssue } from '../issue/issue.mts'
export type { ConfluencePage } from '../page/page.mts'
export type { PageReference } from '../page/page-reference.mts'
