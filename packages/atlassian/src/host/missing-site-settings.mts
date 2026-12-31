import { missingCredentials, type CredentialReader, type MissingSetting } from '@mesh-flow/gateway'
import type { Site as DeclaredSite } from '@mesh-flow/protocol'
import { credentialNamesOf, exampleCloudEmail } from './site.mts'

/**
 * What the connector still needs: the Atlassian account's email and API token when the app
 * connects to a Cloud site, and the personal access token of each Data Center site.
 */
export function missingSiteSettings(
	credentials: CredentialReader,
	sites: readonly DeclaredSite[],
	abortSignal: AbortSignal,
): Promise<MissingSetting[]> {
	const needed = sites.flatMap((site) => {
		const names = credentialNamesOf(site.url)
		return names.email === undefined ? [{ name: names.token }] : [{ name: names.email, example: exampleCloudEmail }, { name: names.token }]
	})
	// Cloud sites share the account's credentials: each is asked for once.
	const once = needed.filter((setting, index) => needed.findIndex((other) => other.name === setting.name) === index)
	return missingCredentials(credentials, once, abortSignal)
}
