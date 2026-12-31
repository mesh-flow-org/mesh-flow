/**
 * The team's Jira and Confluence, on Atlassian Cloud, each on a site of its own. Their URLs are
 * config, written down here, not settings: the app's build lists them, and the runs reach these
 * sites and no other. One Atlassian account signs in to both:
 * `mesh-flow credential set atlassian/cloud/email` and `mesh-flow credential set atlassian/cloud/token`.
 */
import { atlassian } from '@mesh-flow/atlassian'

export const companyAtlassian = atlassian.cloud({
	jira: 'https://example.atlassian.net',
	confluence: 'https://example-wiki.atlassian.net',
})
