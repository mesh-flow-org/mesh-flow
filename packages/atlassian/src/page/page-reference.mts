import { otherSite } from '../site.mts'
import { PageId } from '../tools/page-tools.mts'

/**
 * A page, by its id, its URL, or anything with an `id`, such as a page found with `search`. One a
 * connection gave also has its `site`, which has to be the connection's.
 */
export type PageReference = string | { readonly id: string; readonly site?: string }

/** Where a page's id is in its URL: `/pages/12345/Title` on Cloud and in newer Data Center, `?pageId=12345` in older. */
const idInUrl = [/\/pages\/(\d+)(?:[/?#]|$)/, /[?&]pageId=(\d+)/]

/** The page's id, from an id or a page URL, or an error saying what to give instead. */
export function pageIdOf(page: PageReference): PageId {
	if (typeof page !== 'string') return PageId.parse(page.id)
	const trimmed = page.trim()
	if (PageId.safeParse(trimmed).success) return trimmed
	for (const pattern of idInUrl) {
		const id = pattern.exec(trimmed)?.[1]
		if (id !== undefined) return id
	}
	throw new Error(
		`${page} is neither a Confluence page id nor a page URL with one, such as https://example.atlassian.net/wiki/spaces/TEAM/pages/12345/Title.`,
	)
}

/**
 * The id of a page of the Confluence at `site`, from an id, a page URL on that site, or a page a
 * connection gave.
 *
 * @throws When the page is on another site, and when `page` is neither an id nor a page URL.
 */
export function pageIdOn(site: string, page: PageReference): PageId {
	if (typeof page !== 'string') {
		if (page.site !== undefined && page.site !== site) throw new Error(otherSite('confluence', `The page ${page.id}`, page.site, site))
		return pageIdOf(page)
	}
	const url = URL.parse(page.trim())
	if (url !== null && !`${url.href}/`.startsWith(`${site}/`))
		throw new Error(`${page} is not a page of the Confluence at ${site}: use the connection of its own site.`)
	return pageIdOf(page)
}
