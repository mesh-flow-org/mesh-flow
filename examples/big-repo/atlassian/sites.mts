/**
 * The team's Jira and Confluence. Their URLs are config, written down here, not settings: the
 * app's build lists them, and the runs reach these sites and no other. Both are on Data Center, each
 * on a host of its own, so each takes a personal access token of its own:
 * `mesh-flow credential set atlassian/jira.example.com/token` and
 * `mesh-flow credential set atlassian/wiki.example.com/token`. On Atlassian Cloud both would be
 * `https://<name>.atlassian.net`, sharing one email and API token.
 */
import { confluence, jira } from '@mesh-flow/atlassian'

export const companyJira = jira.connect({
	url: 'https://jira.example.com',
})

export const companyWiki = confluence.connect({
	url: 'https://wiki.example.com',
})
