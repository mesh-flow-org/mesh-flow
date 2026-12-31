import { atlassianConnector } from '../atlassian-site.mts'

/**
 * The names of the Atlassian account's credentials in the gateway's credential store, which every
 * Cloud site the app connects to shares, as one Atlassian account signs in to all of them:
 *
 * - `atlassian/cloud/email`: the account's email;
 * - `atlassian/cloud/token`: an API token of that account, made at id.atlassian.com without scopes.
 */
export const cloudCredentialNames = Object.freeze({
	email: `${atlassianConnector}/cloud/email`,
	token: `${atlassianConnector}/cloud/token`,
})

/** What a Cloud account's email looks like. */
export const exampleCloudEmail = 'bot@example.com'

/** A site a call reaches, and the account it signs in with. */
export interface Site {
	readonly url: string
	readonly email: string
	readonly token: string
}
