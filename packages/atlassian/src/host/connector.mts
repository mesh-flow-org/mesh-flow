import { connectorHost, type ConnectorHost, type HostTool } from '@mesh-flow/gateway'
import { atlassianConnector } from '../atlassian-site.mts'
import { confluenceApi } from './confluence/confluence-api.mts'
import { confluenceHostTools } from './confluence/confluence-host-tools.mts'
import type { AtlassianHostOptions } from './host-options.mts'
import { jiraApi } from './jira/jira-api.mts'
import { jiraHostTools } from './jira/jira-host-tools.mts'
import { missingSiteSettings } from './missing-site-settings.mts'

/**
 * The host halves of every Jira and Confluence tool, each on the site its call names, which has to
 * be one the run's app connects to with `atlassian.cloud`, with the credentials from the gateway's
 * credential store, read on every call (see `cloudCredentialNames`). The engine loads them itself with
 * `mesh-flow connector add @mesh-flow/atlassian`; call this when you embed a gateway of your own,
 * or to test a workflow against a fake site.
 *
 * @param options - What the tools send requests with, and how they retry. Defaults: the global
 * `fetch` and `defaultFetchRetry`.
 * @returns The host tools, for the gateway.
 *
 * @example A test against a fake site
 * ```ts
 * import { atlassianHostTools, defaultFetchRetry } from '@mesh-flow/atlassian/host'
 *
 * const tools = atlassianHostTools({ fetch: fakeSite.fetch, retry: { ...defaultFetchRetry, waits: [] } })
 * ```
 */
export function atlassianHostTools(options: AtlassianHostOptions = {}): HostTool[] {
	return [...jiraHostTools(jiraApi(options)), ...confluenceHostTools(confluenceApi(options))]
}

/**
 * The Atlassian connector's host half, as `mesh-flow connector add @mesh-flow/atlassian` loads it:
 * {@link atlassianHostTools} with the defaults. Set the Atlassian account's email and API token
 * with `mesh-flow credential set` (see `cloudCredentialNames`); `mesh-flow deploy` and the UI's
 * settings say when they're missing.
 *
 * @example
 * ```sh
 * mesh-flow connector add @mesh-flow/atlassian
 * echo 'bot@example.com' | mesh-flow credential set atlassian/cloud/email
 * mesh-flow credential set atlassian/cloud/token < api-token.txt
 * ```
 */
export const connector: ConnectorHost = connectorHost(atlassianConnector, () => atlassianHostTools(), {
	missingSettings: ({ credentials, sites }, abortSignal) => missingSiteSettings(credentials, sites, abortSignal),
})
