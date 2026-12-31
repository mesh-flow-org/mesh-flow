import { confluenceConnection, type ConfluenceConnection } from './confluence-connection.mts'
import { jiraConnection, type JiraConnection } from './jira-connection.mts'
import { isCloud, productNames, type Product } from './site.mts'

/** Where an organization's Jira and Confluence are: either, or both. */
export interface AtlassianSites {
	/** Jira's URL, such as `https://example.atlassian.net`. */
	readonly jira?: string
	/** Confluence's URL, such as `https://example-wiki.atlassian.net`, with or without `/wiki` on Cloud. */
	readonly confluence?: string
}

/** The connection of each product. */
interface ProductConnections {
	readonly jira: JiraConnection
	readonly confluence: ConfluenceConnection
}

/** The connections to the products `Sites` names: `jira` when it names Jira, `confluence` when it names Confluence. */
export type AtlassianConnection<Sites extends AtlassianSites> = Pick<ProductConnections, keyof Sites & Product>

/**
 * Connects workflow code to an organization's Jira and Confluence on Atlassian Cloud, each on its
 * own site or both on one: what a workflow does there goes through `.jira` and `.confluence`. The
 * URLs are config in code, not settings: the app's build lists them, and a run's host tools reach
 * these sites and the others the app connects to, and no other.
 *
 * One Atlassian account signs in to every Cloud site, as id.atlassian.com does: its email and an
 * API token of it, `atlassian/cloud/email` and `atlassian/cloud/token`, which `mesh-flow deploy`
 * and the UI ask for. They only go to the sites the app connects to. Connect once, in a module of
 * the workflow repository's own, and import the connection where a workflow uses it.
 *
 * @param sites - Jira's URL, Confluence's URL, or both: each the site's `<name>.atlassian.net`
 * address. Atlassian's REST API doesn't answer on a custom domain, so that isn't taken.
 * @returns The connections, `jira` and `confluence`, of the products `sites` names.
 * @throws When `sites` names neither product, when a URL isn't an `atlassian.net` site, such as a
 * custom domain, and when a URL has a path other than Confluence's `/wiki`.
 *
 * @example
 * ```ts
 * // atlassian/sites.mts
 * import { atlassian } from '@mesh-flow/atlassian'
 *
 * export const companyAtlassian = atlassian.cloud({
 * 	jira: 'https://example.atlassian.net',
 * 	confluence: 'https://example-wiki.atlassian.net',
 * })
 *
 * // workflows/develop.mts
 * const story = await companyAtlassian.jira.collect(parameters.key)
 * ```
 */
export function cloud<const Sites extends AtlassianSites>({ jira, confluence }: Sites): AtlassianConnection<Sites> {
	if (jira === undefined && confluence === undefined) throw new Error('Name the URL of Jira, of Confluence, or of both.')
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the keys present are the ones `Sites` names
	return Object.freeze({
		...(jira === undefined ? {} : { jira: jiraConnection(cloudUrl('jira', jira)) }),
		...(confluence === undefined ? {} : { confluence: confluenceConnection(cloudUrl('confluence', confluence)) }),
	}) as unknown as AtlassianConnection<Sites>
}

/** `url`, once it is an Atlassian Cloud site's address. */
function cloudUrl(product: Product, url: string): string {
	if (isCloud(url)) return url
	throw new Error(
		`${url} isn't an Atlassian Cloud site. Use ${productNames[product]}'s <name>.atlassian.net address: Atlassian's REST API doesn't answer on a custom domain.`,
	)
}
