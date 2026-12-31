import { SiteUrl } from '@mesh-flow/protocol'
import { z } from 'zod'

/** The connector's name, which the sites an app declares go under. */
export const atlassianConnector = 'atlassian'

/** The products this connector speaks to. */
export const products = Object.freeze(['jira', 'confluence'] as const)
export type Product = (typeof products)[number]

/** How a product is named in a message. */
export const productNames: Readonly<Record<Product, string>> = Object.freeze({ jira: 'Jira', confluence: 'Confluence' })

/**
 * The site a host tool's call is for, by its URL, such as `https://example.atlassian.net`. The
 * connection fills it in, never an agent; the host checks it is a site the app declares.
 */
export const AtlassianSiteUrl = z.string().min(1)

/** Where Atlassian Cloud's sites are: every one is a host under it. */
const cloudDomain = '.atlassian.net'

/** Where Confluence is on an Atlassian Cloud site. */
export const cloudConfluencePath = '/wiki'

/**
 * Whether `site` is on Atlassian Cloud, by its host: every Cloud site is at `<name>.atlassian.net`,
 * and its REST API only answers there, also when the site has a custom domain. Only such a site
 * gets the Atlassian account's credentials, so a custom domain never does.
 */
export function isCloud(site: string): boolean {
	return new URL(site).hostname.endsWith(cloudDomain)
}

/**
 * The site at `url` as the connector keeps it, for `product`: `SiteUrl`'s way of writing it, without
 * Confluence's `/wiki`, which the connector adds to every call.
 *
 * @throws When `url` isn't a site's URL, when it isn't an Atlassian Cloud site, such as a custom
 * domain, and when it has a port, or a path other than Confluence's.
 */
export function atlassianSite(product: Product, url: string): string {
	const site = SiteUrl.parse(url)
	if (!isCloud(site))
		throw new Error(
			`${url} isn't an Atlassian Cloud site. Use ${productNames[product]}'s <name>.atlassian.net address: Atlassian's REST API doesn't answer on a custom domain.`,
		)
	const { origin, pathname, port } = new URL(site)
	if (port !== '')
		throw new Error(
			`${url} is an Atlassian Cloud site with a port: Cloud only answers on HTTPS's default port, so use ${origin.replace(`:${port}`, '')}.`,
		)
	if (pathname === '/' || (product === 'confluence' && pathname === cloudConfluencePath)) return origin
	throw new Error(`${url} is an Atlassian Cloud site with a path: use the site itself, such as ${origin}.`)
}

/**
 * Whether `itsSite`, as an issue or a page carries it, is the connection's `connectionSite`:
 * compared by origin, so case, a slash at the end or Confluence's `/wiki` don't count.
 */
export function isSite(itsSite: string, connectionSite: string): boolean {
	return URL.parse(itsSite)?.origin === connectionSite
}

/** Says that `what` is on the site at `itsSite`, not on the connection's `connectionSite`. */
export function otherSiteMessage(product: Product, what: string, itsSite: string, connectionSite: string): string {
	return `${what} is on the ${productNames[product]} at ${itsSite}, not on ${connectionSite}: use the connection it came from.`
}
