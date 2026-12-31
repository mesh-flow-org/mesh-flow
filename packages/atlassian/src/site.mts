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
 * The site a host tool's call is for, by its URL, such as `https://jira.example.com`. The
 * connection fills it in, never an agent; the host checks it is a site the app declares.
 */
export const AtlassianSiteUrl = z.string().min(1)

/** Where Atlassian Cloud's sites are: every one is a host under it. */
const cloudDomain = '.atlassian.net'

/** Where Confluence is on an Atlassian Cloud site. */
export const cloudConfluencePath = '/wiki'

/**
 * Whether `site` is on Atlassian Cloud, by its host: every Cloud site is at `<name>.atlassian.net`,
 * and its REST API only answers there, also when the site has a custom domain. Any other site is
 * Data Center. A Cloud site is where the Atlassian account's credentials may go, so a custom
 * domain never gets them.
 */
export function isCloud(site: string): boolean {
	return new URL(site).hostname.endsWith(cloudDomain)
}

/**
 * The site at `url` as the connector keeps it, for `product`: `SiteUrl`'s way of writing it, and on
 * Cloud without `/wiki`, so Jira and Confluence on one Cloud site are one site, with one sign-in.
 *
 * @throws When `url` isn't a site's URL, and when a Cloud site has a path other than Confluence's.
 */
export function atlassianSite(product: Product, url: string): string {
	const site = SiteUrl.parse(url)
	if (!isCloud(site)) return site
	const { origin, pathname } = new URL(site)
	if (pathname === '/' || (product === 'confluence' && pathname === cloudConfluencePath)) return origin
	throw new Error(`${url} is an Atlassian Cloud site with a path: use the site itself, such as ${origin}.`)
}

/** What a character outside a credential name turns into in a site's key. */
const replacement = '_'

/**
 * A site's URL as a name: its host, with `_` for the `:` before a port, and its path, such as
 * `jira.example.com` or `example.com_8443/confluence`. A Data Center site's token goes under it,
 * so two sites never share one.
 */
export function siteKey(site: string): string {
	const { host, pathname } = new URL(site)
	return `${host}${pathname.replace(/\/+$/, '')}`.replaceAll(/[^\w./-]/g, replacement)
}

/** Says that `what` is on the site at `itsSite`, not on this connection's. */
export function otherSite(product: Product, what: string, itsSite: string, site: string): string {
	return `${what} is on the ${productNames[product]} at ${itsSite}, not on ${site}: use the connection it came from.`
}
