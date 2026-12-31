import { atlassianConnector, isCloud, siteKey } from '../site.mts'

/**
 * The names of a site's credentials in the gateway's credential store, under its host and path,
 * so each only ever goes to its own site:
 *
 * - `atlassian/<site>/token`: on Data Center a personal access token, on Cloud an API token;
 * - `atlassian/<site>/email`: on Cloud only, the email of the account the API token is of.
 *
 * Jira and Confluence on one Cloud site share them; on Data Center each product's site has its own.
 *
 * @param site - The site's URL, such as `https://jira.example.com` or `https://example.atlassian.net`.
 * @returns The names, with `email` only for a Cloud site.
 *
 * @example
 * ```ts
 * const dataCenter = credentialNamesOf('https://wiki.example.com')
 * // { token: 'atlassian/wiki.example.com/token' }
 * const cloud = credentialNamesOf('https://example.atlassian.net')
 * // { token: 'atlassian/example.atlassian.net/token', email: 'atlassian/example.atlassian.net/email' }
 * ```
 */
export function credentialNamesOf(site: string): Readonly<{ token: string; email?: string }> {
	const prefix = `${atlassianConnector}/${siteKey(site)}`
	return Object.freeze({ token: `${prefix}/token`, ...(isCloud(site) ? { email: `${prefix}/email` } : {}) })
}

/** What a Cloud account's email looks like. */
export const exampleCloudEmail = 'bot@example.com'

/** Where a product runs, and how to sign in to it. */
export type Site =
	| { readonly deployment: 'cloud'; readonly url: string; readonly email: string; readonly token: string }
	| { readonly deployment: 'data-center'; readonly url: string; readonly token: string }
