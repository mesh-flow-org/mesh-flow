import { atlassianConnector, isCloud, siteKey } from '../site.mts'

/**
 * The names of a site's credentials in the gateway's credential store:
 *
 * - On Atlassian Cloud, the account's, which every Cloud site the app connects to shares, as one
 *   Atlassian account signs in to all of them: `atlassian/cloud/email`, the account's email, and
 *   `atlassian/cloud/token`, an API token of that account.
 * - On Data Center, the site's own, under its host and path, so it only ever goes to that site:
 *   `atlassian/<site>/token`, a personal access token.
 *
 * @param site - The site's URL, such as `https://jira.example.com` or `https://example.atlassian.net`.
 * @returns The names, with `email` only for a Cloud site.
 *
 * @example
 * ```ts
 * const dataCenter = credentialNamesOf('https://wiki.example.com')
 * // { token: 'atlassian/wiki.example.com/token' }
 * const cloud = credentialNamesOf('https://example.atlassian.net')
 * // { token: 'atlassian/cloud/token', email: 'atlassian/cloud/email' }
 * ```
 */
export function credentialNamesOf(site: string): Readonly<{ token: string; email?: string }> {
	if (isCloud(site)) return cloudCredentialNames
	return Object.freeze({ token: `${atlassianConnector}/${siteKey(site)}/token` })
}

/** The Atlassian Cloud account's credentials, which every Cloud site shares. */
const cloudCredentialNames = Object.freeze({ email: `${atlassianConnector}/cloud/email`, token: `${atlassianConnector}/cloud/token` })

/** What a Cloud account's email looks like. */
export const exampleCloudEmail = 'bot@example.com'

/** Where a product runs, and how to sign in to it. */
export type Site =
	| { readonly deployment: 'cloud'; readonly url: string; readonly email: string; readonly token: string }
	| { readonly deployment: 'data-center'; readonly url: string; readonly token: string }
