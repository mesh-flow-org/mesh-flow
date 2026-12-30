import type { HostToolContext } from '@mesh-flow/gateway'
import { gitlabComUrl, gitlabConnector } from '../site.mts'

/**
 * The client ID of mesh-flow's own OAuth app on gitlab.com, which `gitlab.public` signs in with.
 * Not registered yet: until it is, gitlab.com takes a token, as a site without a client ID does.
 */
export const gitlabComClientId: string | undefined = undefined

/**
 * The client ID gitlab.com signs in with for `options`: the one they give, also when that is none,
 * or else {@link gitlabComClientId}.
 */
export function publicClientIdOf(options: { readonly gitlabComClientId?: string | undefined }): string | undefined {
	return Object.hasOwn(options, 'gitlabComClientId') ? options.gitlabComClientId : gitlabComClientId
}

/** The client ID `site` signs in with: the one the app declares it with, or for gitlab.com, the connector's own. */
export function clientIdOf(
	context: Pick<HostToolContext, 'sites'>,
	site: string,
	publicClientId: string | undefined = gitlabComClientId,
): string | undefined {
	const declared = context.sites.find((listed) => listed.connector === gitlabConnector && listed.url === site)
	if (declared !== undefined) return declared.clientId
	return site === gitlabComUrl ? publicClientId : undefined
}
