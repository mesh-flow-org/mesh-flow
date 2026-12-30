import { declaredSite, type HostToolContext } from '@mesh-flow/gateway'
import { gitlabComUrl, gitlabConnector, siteKey } from '../site.mts'

/**
 * The name of a GitLab's token in the gateway's credential store, one per site, such as
 * `gitlab/gitlab.example.com/token`: `mesh-flow credential set gitlab/gitlab.example.com/token`.
 */
export function tokenCredentialOf(site: string): string {
	return `${gitlabConnector}/${siteKey(site)}/token`
}

/** A GitLab a call reaches, and the token it reaches it with. */
export interface Site {
	/** The GitLab's URL, without a slash at the end, such as `https://gitlab.com`. */
	readonly url: string
	readonly token: string
}

/**
 * The GitLab a call names, once it is one the run's app declares, or gitlab.com, which
 * `gitlab.public` reaches without a declaration.
 *
 * @throws When the app doesn't declare the site, and it isn't gitlab.com.
 */
export function declaredGitlabSite(context: Pick<HostToolContext, 'sites'>, url: string): string {
	return declaredSite(context, gitlabConnector, url, [gitlabComUrl])
}

/**
 * The site a call names, once it is one the app declares or gitlab.com, and the token set for it, or an error
 * saying how to set it. A token is only ever read for its own site, so it never reaches another.
 */
export async function readSite(context: HostToolContext, url: string): Promise<Site> {
	const site = declaredGitlabSite(context, url)
	const credential = tokenCredentialOf(site)
	const token = await context.credentials.get(credential, context.abortSignal)
	if (token === undefined) throw new Error(`There is no GitLab token for ${site}. Set it with \`mesh-flow credential set ${credential}\`.`)
	return { url: site, token }
}
