import { defaultFetchRetry, retryingFetch, type HostToolContext } from '@mesh-flow/gateway'
import { createClient, type Client } from 'jira.js/core'
import { atlassianResends } from '../atlassian-resends.mts'
import type { AtlassianHostOptions } from '../host-options.mts'
import { cloudConfluencePath } from '../../site.mts'
import { readSite } from '../read-site.mts'
import type { ConfluenceSite } from './confluence-site.mts'
import { RawPage, RawSearch } from './raw-page.mts'
import { RawUser } from './raw-user.mts'

/** The Confluence site a call names, with its credentials from the credential store. */
export type ConfluenceApi = (context: HostToolContext, url: string) => Promise<ConfluenceSite>

/** What a read of a page expands: its rendered body, space and version. */
const pageExpand = 'body.view,space,version'

/** What a search expands: each result's space. */
const searchExpand = 'content.space'

/**
 * Opens Confluence for host tools, on REST API v1, which Cloud and Data Center share. Every call
 * reads the token of the site it names from the credential store. A Cloud site is under `/wiki`,
 * signed in with its email and API token; a Data Center site signs in with its personal access token.
 */
export function confluenceApi(options: AtlassianHostOptions = {}): ConfluenceApi {
	return async (context, siteUrl) => {
		const site = await readSite('confluence', context, siteUrl)
		const url = site.deployment === 'cloud' ? `${site.url}${cloudConfluencePath}` : site.url
		const config = {
			host: url,
			auth:
				site.deployment === 'cloud'
					? ({ type: 'basic', email: site.email, apiToken: site.token } as const)
					: ({ type: 'bearer', token: site.token } as const),
			// The client sends each request once; what may be sent again is sent again here, as by the code host connectors.
			fetch: retryingFetch(options.fetch ?? fetch, options.retry ?? defaultFetchRetry, atlassianResends),
		}
		return confluenceSite(createClient(config), url)
	}
}

function confluenceSite(client: Client, url: string): ConfluenceSite {
	return {
		url,
		page: (id, abortSignal) =>
			client.sendRequest({
				url: `/rest/api/content/${encodeURIComponent(id)}`,
				searchParams: { expand: pageExpand },
				schema: RawPage,
				signal: abortSignal,
			}),
		search: (cql, limit, abortSignal) =>
			client.sendRequest({
				url: '/rest/api/search',
				searchParams: { cql, limit, expand: searchExpand, excerpt: 'highlight' },
				schema: RawSearch,
				signal: abortSignal,
			}),
		async user({ accountId, username }, abortSignal) {
			const lookup = async (searchParams: Record<string, string>) => {
				const user = await client.sendRequest({ url: '/rest/api/user', searchParams, schema: RawUser, signal: abortSignal })
				return { name: user.displayName, email: user.email }
			}
			if (accountId !== undefined) return lookup({ accountId })
			if (username !== undefined) return lookup({ username })
			return undefined
		},
	}
}
