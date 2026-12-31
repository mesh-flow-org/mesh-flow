import { missingCredentials, type CredentialReader, type MissingSetting } from '@mesh-flow/gateway'
import type { Site as DeclaredSite } from '@mesh-flow/protocol'
import { credentialNamesOf, exampleCloudEmail } from './site.mts'

/**
 * What the connector still needs: the credentials of each site the app connects to, the email and
 * API token of a Cloud site and the personal access token of a Data Center site.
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
	return missingCredentials(credentials, needed, abortSignal)
}
