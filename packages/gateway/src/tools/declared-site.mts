import { SiteUrl } from '@mesh-flow/protocol'
import type { HostToolContext } from './host-tool.mts'

/**
 * The site a call names, once it is one the run's app declares for `connector`: the only sites a
 * connector's credentials go to. A call for any other site, such as one a sandbox made up, is
 * refused before anything is sent, so a token set for one site never reaches another. A connector
 * may reach `alsoReached` without a declaration, such as gitlab.com for GitLab.
 *
 * @param context - The host tool's context, with the sites the run's app declares.
 * @param connector - The connector the site has to be declared for, such as `gitlab`.
 * @param url - The site the call names, in any way of writing it.
 * @param alsoReached - Sites the connector reaches without a declaration, in the way `SiteUrl` keeps them.
 * @returns The site, in the one way it is kept: what its credential is named after.
 * @throws When the app doesn't declare `url` for `connector`.
 *
 * @example
 * ```ts
 * const site = declaredSite(context, 'gitlab', input.site)
 * const token = await context.credentials.get(`gitlab/${hostOf(site)}/token`, context.abortSignal)
 * ```
 */
export function declaredSite(
	context: Pick<HostToolContext, 'sites'>,
	connector: string,
	url: string,
	alsoReached: readonly string[] = [],
): string {
	const parsed = SiteUrl.safeParse(url)
	const site = parsed.success ? parsed.data : undefined
	const declared = context.sites.some((listed) => listed.connector === connector && listed.url === site)
	if (site !== undefined && (declared || alsoReached.includes(site))) return site
	throw new Error(
		`The app doesn't declare ${url} for ${connector}: a run reaches only the sites its code declares, such as with ${connector}.connect({ url }).`,
	)
}
