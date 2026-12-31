import { tool, toPrompt, workspace, type Tool, type ToolContext } from '@mesh-flow/core'
import { z } from 'zod'
import { stubs } from '../stubs.mts'
import { searchPages, type PageData, type PageId } from '../tools/page-tools.mts'
import { pageMarkdownOf } from './markdown.mts'

/** Where collected pages are dumped, for agents to read. */
const pagesFolder = workspace.folder('confluence', { description: 'the Confluence pages this run read, one Markdown file each' })

/** A collected page: what Confluence has, and its Markdown dump in the workspace, which is how it appears in a prompt. */
export interface ConfluencePage extends PageData {
	/** The Confluence it is on, by the URL of its connection. */
	readonly site: string
	/** The dump, relative to the workspace. */
	readonly path: string
	/** The dump's absolute path, which is how it renders in a prompt. */
	[toPrompt](): string
}

/** What the search takes: the words, the space, and how many pages to list. */
export type PageSearchInput = Omit<z.input<typeof searchPages.input>, 'site'>

/** What the search finds: the pages, and whether more match. */
export type PageSearchOutput = z.output<typeof searchPages.output>

/** Collects a page of the Confluence at `site`: see `ConfluenceConnection.collect`. */
export async function collect(site: string, id: PageId, context?: ToolContext): Promise<ConfluencePage> {
	const data = await stubs.getPage({ site, id }, context)
	const file = workspace.file(`${pagesFolder.path}/${data.id}.md`)
	await file.write(pageMarkdownOf(data))
	const location = file.location()
	return Object.freeze({ ...data, site, path: file.path, [toPrompt]: () => location })
}

/**
 * The dump tool of the Confluence at `site`, with `idOf` reading the page the agent names: see
 * `ConfluenceConnection.dump`.
 */
export function dumpOn(site: string, idOf: (page: string) => PageId): Tool<{ page: string }, { path: string }> {
	return tool('confluenceDump', {
		description: `Writes a Confluence page of ${site}, by its id or URL, as Markdown into the workspace and returns the file`,
		input: z.object({ page: z.string().min(1).describe('The page id, or its URL') }),
		action: async ({ page }, context) => ({ path: (await collect(site, idOf(page), context))[toPrompt]() }),
	})
}

/**
 * The page search of the Confluence at `site`, which a connection hands out as its `search`: see
 * `ConfluenceConnection.search`. The agent gives the words; the site is the connection's.
 */
export function searchOn(site: string): Tool<PageSearchInput, PageSearchOutput> {
	return tool(searchPages.name, {
		description: `${searchPages.description} The pages are on the Confluence at ${site}.`,
		input: searchPages.input.omit({ site: true }),
		action: (input, context) => stubs.searchPages({ ...input, site }, context),
	})
}
