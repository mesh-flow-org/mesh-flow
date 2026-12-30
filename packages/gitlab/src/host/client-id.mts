import type { HostToolContext } from '@mesh-flow/gateway'
import { gitlabComUrl, gitlabConnector } from '../site.mts'

/**
 * The client ID of mesh-flow's own OAuth app on gitlab.com, which `gitlab.public` signs in with:
 * the application ID of the mesh-flow-org group's application, public and with the `api` scope.
 */
export const gitlabComClientId = 'd51699d27f0e38939487d9821fd82a953245da64ae156cf73aa952b3fb078de4'

/**
 * The client ID gitlab.com signs in with for `options`: the one they give, also when that is none,
 * or else {@link gitlabComClientId}.
 */
export function publicClientIdOf(options: { readonly gitlabComClientId?: string | undefined }): string | undefined {
	return Object.hasOwn(options, 'gitlabComClientId') ? options.gitlabComClientId : gitlabComClientId
}

/**
 * The client ID `site` signs in with: the one the app declares it with, or for gitlab.com,
 * `publicClientId`, which is none when the connector was given none.
 */
export function clientIdOf(context: Pick<HostToolContext, 'sites'>, site: string, publicClientId: string | undefined): string | undefined {
	const declared = context.sites.find((listed) => listed.connector === gitlabConnector && listed.url === site)
	if (declared !== undefined) return declared.clientId
	return site === gitlabComUrl ? publicClientId : undefined
}
