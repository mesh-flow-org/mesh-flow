import { missingCredentials, type CredentialReader, type MissingSetting } from '@mesh-flow/gateway'
import type { Site as DeclaredSite } from '@mesh-flow/protocol'
import { cloudCredentialNames, exampleCloudEmail } from './site.mts'

/**
 * What the connector still needs: the Atlassian account's email and API token, once the app
 * connects to a site. An app without Atlassian sites needs nothing.
 */
export function missingSiteSettings(
	credentials: CredentialReader,
	sites: readonly DeclaredSite[],
	abortSignal: AbortSignal,
): Promise<MissingSetting[]> {
	if (sites.length === 0) return Promise.resolve([])
	return missingCredentials(
		credentials,
		[{ name: cloudCredentialNames.email, example: exampleCloudEmail }, { name: cloudCredentialNames.token }],
		abortSignal,
	)
}
