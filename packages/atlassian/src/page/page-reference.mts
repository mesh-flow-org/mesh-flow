import { isSite, otherSiteMessage } from '../atlassian-site.mts'
import { PageId } from '../tools/page-tools.mts'

/**
 * A page, by its id, its URL, or anything with an `id`, such as a page found with `search`. One a
 * connection gave also has its `site`, which has to be the connection's.
 */
export type PageReference = string | { readonly id: string; readonly site?: string }

/** Where a page's id is in its URL: `/pages/12345/Title`, or `?pageId=12345` in an older link. */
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
		if (page.site !== undefined && !isSite(page.site, site))
			throw new Error(otherSiteMessage('confluence', `The page ${page.id}`, page.site, site))
		return pageIdOf(page)
	}
	const url = URL.parse(page.trim())
	if (url !== null && !isSite(url.href, site)) throw new Error(otherSiteMessage('confluence', `The page ${page.trim()}`, url.origin, site))
	return pageIdOf(page)
}
