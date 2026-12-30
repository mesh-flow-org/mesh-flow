import { SiteUrl } from '@mesh-flow/protocol'
import type { HostToolContext } from './host-tool.mts'

/**
 * The site a call names, once it is one the run's app declares for `connector`: the only sites a
 * connector's credentials go to. A call for any other site, such as one a sandbox made up, is
 * refused before anything is sent, so a token set for one site never reaches another. A connector
 * may reach `alsoReached` without a declaration, such as gitlab.com for GitLab.
 *
 * ```ts
 * const site = declaredSite(context, 'gitlab', input.site)
 * const token = await context.credentials.get(`gitlab/${hostOf(site)}/token`, context.abortSignal)
 * ```
 *
 * @throws When the app doesn't declare `url` for `connector`.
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
		`The app doesn't connect to ${url} with ${connector}: only to the sites its code declares, such as with ${connector}.connect(url).`,
	)
}
