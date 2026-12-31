import { connectorSite, type Tool, type ToolContext } from '@mesh-flow/core'
import { collect, dumpOn, searchOn, type ConfluencePage, type PageSearchInput, type PageSearchOutput } from './page/page.mts'
import { pageIdOn, type PageReference } from './page/page-reference.mts'
import { atlassianConnector, atlassianSite } from './atlassian-site.mts'

/**
 * One Confluence, as workflow code reaches it: `atlassian.cloud({ confluence })`. Everything a
 * workflow reads there goes through it, and a page it collected or found remembers its Confluence:
 * handing one to the connection of another Confluence fails. Its host tools only reach this site,
 * signed in as the app's Atlassian account. Two connections' tools can't share one loop, as they
 * have the same names.
 */
export interface ConfluenceConnection {
	/** The Confluence's URL, such as `https://example-wiki.atlassian.net`, without `/wiki` or a slash at the end. */
	readonly url: string

	/**
	 * Collects a page, by its id or its URL: reads it from Confluence and writes it as Markdown into
	 * `confluence/<id>.md` in the workspace, with its title, URL, space, version and when it was last
	 * updated as frontmatter. A mention reads as `` `@mention({ name, email, id })` ``, without the
	 * email when the site keeps it private. The whole of what an agent reads is in
	 * `test/confluence.spec.md` in the repository:
	 * https://github.com/mesh-flow-org/mesh-flow/blob/main/packages/atlassian/test/confluence.spec.md
	 *
	 * Collecting a page again writes it again, as it is in Confluence by then. Runs on the host,
	 * through the gateway, so the token never reaches the sandbox.
	 *
	 * In a prompt the result renders as the Markdown file's absolute path. In code, its fields are what
	 * Confluence has.
	 *
	 * @param page - The page's id, such as `12345`; its URL on this site, as Confluence shows
	 * it (`.../pages/12345/Title` or `...?pageId=12345`); or anything with an `id`, such as a page found
	 * with `search`.
	 * @param context - Leave it out in workflow code, where the run's signal stops the call. Pass the
	 * context a tool's action got when you call this from a tool of your own.
	 * @returns The page, with `path` the Markdown file relative to the workspace.
	 * @throws When `page` is neither an id nor a page URL, when it is on another site, and when
	 * Confluence has no such page, or the token can't read it.
	 *
	 * @example From code
	 * ```ts
	 * const guidelines = await companyAtlassian.confluence.collect('https://example-wiki.atlassian.net/wiki/spaces/TEAM/pages/12345/Guidelines')
	 * const version = String(guidelines.version)
	 * await companyAtlassian.jira.comment(story, `Follows [${guidelines.title}](${guidelines.url}), version ${version}.`, { key: 'guidelines' })
	 * ```
	 *
	 * @example In a prompt
	 * ```ts
	 * const guidelines = await companyAtlassian.confluence.collect('12345')
	 * await developer.loop`Implement ${story} in ${repository}. Follow ${guidelines} while you work.`
	 * ```
	 */
	readonly collect: (page: PageReference, context?: ToolContext) => Promise<ConfluencePage>

	/**
	 * The agent's form of `collect`: dumps a page to Markdown in the workspace and returns `{ path }`,
	 * the dump's absolute path, for an agent that found the page with `search` or in a link. Code that
	 * wants the page's fields calls `collect` instead.
	 *
	 * Input: `{ page }`, the page's id or its URL.
	 *
	 * @throws When `page` is neither an id nor a page URL, when it is on another site, and when
	 * Confluence has no such page, or the token can't read it.
	 *
	 * @example From code
	 * ```ts
	 * const { path } = await companyAtlassian.confluence.dump({ page: '12345' })
	 * ```
	 *
	 * @example For an agent
	 * ```ts
	 * await researcher.loop`Research ${story}. Read the pages it links to with ${companyAtlassian.confluence.dump}.`
	 * ```
	 */
	readonly dump: Tool<{ page: string }, { path: string }>

	/**
	 * Searches Confluence pages by their text: a tool for agents, and a function for code. Returns each
	 * page's id, title, space, URL and an excerpt of where the words are, and whether more pages match
	 * than came back; `dump` and `collect` read one in full.
	 *
	 * Input: `{ text, space?, limit? }`. `text` is the words to look for; `space` keeps the search to
	 * the space with that key, such as `TEAM`; `limit` is how many pages come back, 20 by default and
	 * 50 at most. Only pages are searched, not blog posts, comments or attachments.
	 *
	 * @throws When Confluence turns the search down.
	 *
	 * @example From code
	 * ```ts
	 * const { pages } = await companyAtlassian.confluence.search({ text: 'release process', space: 'TEAM', limit: 5 })
	 * const [first] = pages
	 * const releaseProcess = first === undefined ? undefined : await companyAtlassian.confluence.collect(first)
	 * ```
	 *
	 * @example For an agent
	 * ```ts
	 * await researcher.loop`Research ${story}. Find the team's guidelines with ${companyAtlassian.confluence.search} and read them with ${companyAtlassian.confluence.dump}.`
	 * ```
	 */
	readonly search: Tool<PageSearchInput, PageSearchOutput>
}

/** The connection to the Confluence at `url`, declared as a site of the app: see `atlassian.cloud`. */
export function confluenceConnection(url: string): ConfluenceConnection {
	const site = connectorSite(atlassianConnector, atlassianSite('confluence', url)).url
	const idOf = (page: PageReference) => pageIdOn(site, page)
	return Object.freeze<ConfluenceConnection>({
		url: site,
		collect: async (page, context) => collect(site, idOf(page), context),
		dump: dumpOn(site, idOf),
		search: searchOn(site),
	})
}
