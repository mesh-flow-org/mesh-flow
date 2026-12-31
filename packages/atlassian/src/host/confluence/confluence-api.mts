import { defaultFetchRetry, retryingFetch, type HostToolContext } from '@mesh-flow/gateway'
import { createClient, type Client } from 'jira.js/core'
import { atlassianResends } from '../atlassian-resends.mts'
import type { AtlassianHostOptions } from '../host-options.mts'
import { cloudConfluencePath } from '../../atlassian-site.mts'
import { readSite } from '../read-site.mts'
import type { ConfluenceSite } from './confluence-site.mts'
import { RawPage, RawSearch } from './raw-page.mts'
import { RawUser } from './raw-user.mts'
import { orWhenSignedOut } from '../signed-out.mts'
import { z } from 'zod'

/** The Confluence site a call names, with its credentials from the credential store. */
export type ConfluenceApi = (context: HostToolContext, url: string) => Promise<ConfluenceSite>

/** What a read of a page expands: its rendered body, space and version. */
const pageExpand = 'body.view,space,version'

/** Who Confluence says the credentials are: `anonymous` when it doesn't take them. */
const CurrentUser = z.object({ type: z.string().optional(), accountId: z.string().optional() })

/** What a search expands: each result's space. */
const searchExpand = 'content.space'

/**
 * Opens Confluence for host tools, on REST API v1, under `/wiki` on its site. Every call reads the
 * Atlassian account's email and API token from the credential store, and signs in with them.
 */
export function confluenceApi(options: AtlassianHostOptions = {}): ConfluenceApi {
	return async (context, siteUrl) => {
		const site = await readSite('confluence', context, siteUrl)
		const url = `${site.url}${cloudConfluencePath}`
		const config = {
			host: url,
			auth: { type: 'basic', email: site.email, apiToken: site.token } as const,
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
		signedIn: (abortSignal) =>
			orWhenSignedOut(async () => {
				const user = await client.sendRequest({ url: '/rest/api/user/current', schema: CurrentUser, signal: abortSignal })
				return user.type !== 'anonymous' && user.accountId !== undefined
			}),
		async user({ accountId }, abortSignal) {
			if (accountId === undefined) return undefined
			const user = await client.sendRequest({ url: '/rest/api/user', searchParams: { accountId }, schema: RawUser, signal: abortSignal })
			return { name: user.displayName, email: user.email }
		},
	}
}
