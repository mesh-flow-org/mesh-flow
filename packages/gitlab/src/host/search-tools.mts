import { hostTool, type HostTool } from '@mesh-flow/gateway'
import { z } from 'zod'
import { searchCode, searchRepositories, type CodeSearchResult } from '../tools/search-tools.mts'
import { projectSegment, type ApiClient, type GitlabClient } from './api.mts'
import { badRequest, forbidden } from './gitlab-statuses.mts'
import { GitlabRequestError, isGone } from './request-error.mts'

/** A project as GitLab's search lists it, in the fields the tool passes on. */
const ApiProject = z.object({
	path_with_namespace: z.string(),
	name: z.string(),
	description: z.string().nullable().optional(),
	web_url: z.url(),
	default_branch: z.string().nullable().optional(),
})

/** A line GitLab's code search found, in the fields the tool passes on. */
const ApiBlob = z.object({
	path: z.string(),
	startline: z.int(),
	data: z.string(),
	project_id: z.int(),
})

/** A project as GitLab answers for its id, for the path a code search result doesn't have. */
const ApiProjectPath = z.object({ path_with_namespace: z.string() })

/** The first line of a file, as a match counts lines. */
const firstLine = 1

/**
 * What GitLab says when it has no code search across projects: no advanced search, no exact code
 * search, or search turned off.
 */
const noSearchAcrossProjects = /advanced search|exact code search|zoekt|global search is disabled|scope not supported/i

/** The host half of the project search and the code search. */
export function searchHostTools(api: ApiClient): HostTool[] {
	return [
		hostTool(searchRepositories, async ({ site, query, limit }, context) => {
			const client = await api(context, site)
			const { items, more } = await client.firstPage('/projects', ApiProject, limit, {
				search: query,
				// The path too, so `backend/api` finds the project of that path.
				search_namespaces: true,
				membership: true,
				simple: true,
				order_by: 'last_activity_at',
			})
			const repositories = items.map((project) => ({
				repository: project.path_with_namespace,
				name: project.name,
				description: project.description ?? '',
				url: project.web_url,
				...(project.default_branch === null || project.default_branch === undefined ? {} : { defaultBranch: project.default_branch }),
			}))
			return { repositories, more }
		}),
		hostTool(searchCode, async ({ site, query, repository, limit }, context): Promise<CodeSearchResult> => {
			const client = await api(context, site)
			const path = repository === undefined ? '/search' : `${projectSegment(repository)}/search`
			let found: { items: z.output<typeof ApiBlob>[]; more: boolean }
			try {
				found = await client.firstPage(path, ApiBlob, limit, { scope: 'blobs', search: query })
			} catch (error) {
				const reason = whyNotSearched(error, site, repository)
				if (reason === undefined) throw error
				return { searched: false, reason }
			}
			const pathOf = await projectPaths(client, repository, found.items)
			const matches = found.items.map((blob) => ({
				repository: pathOf(blob.project_id),
				path: blob.path,
				// GitLab counts a match on the file's first line as line 0 in some versions; a match counts from 1.
				startLine: Math.max(firstLine, blob.startline),
				text: blob.data,
			}))
			return { searched: true, matches, more: found.more }
		}),
	]
}

/**
 * The path of each project the code search found, by its id: the project searched in, or asked of
 * GitLab, once per project and one after another, for a search across projects.
 */
async function projectPaths(
	client: GitlabClient,
	repository: string | undefined,
	blobs: readonly z.output<typeof ApiBlob>[],
): Promise<(id: number) => string> {
	if (repository !== undefined) return () => repository
	const paths = new Map<number, string>()
	for (const id of new Set(blobs.map((blob) => blob.project_id))) {
		const project = await client.request('GET', `/projects/${String(id)}`, ApiProjectPath)
		paths.set(id, project.path_with_namespace)
	}
	return (id) => {
		const path = paths.get(id)
		if (path === undefined) throw new Error(`The code search found project ${String(id)}, whose path wasn't looked up.`)
		return path
	}
}

/**
 * Why GitLab didn't search, when that's something the agent can work around: a project it doesn't
 * have or whose code the token can't read, or a GitLab that only searches code one project at a
 * time. Anything else, such as a refused token, is left to throw.
 */
function whyNotSearched(error: unknown, site: string, repository: string | undefined): string | undefined {
	if (!(error instanceof GitlabRequestError)) return undefined
	if (repository !== undefined) {
		if (isGone(error))
			return `The GitLab at ${site} has no project ${repository}, or the token can't see it. Find its path with the project search.`
		if (error.status === forbidden) return `The token can't read the code of ${repository} on the GitLab at ${site}. ${error.message}`
		return undefined
	}
	const refused = error.status === badRequest || error.status === forbidden
	if (refused && noSearchAcrossProjects.test(error.message))
		return (
			`The GitLab at ${site} only searches code in one project at a time, as it has no advanced search or exact code search. ` +
			`Search one project by its repository. ${error.message}`
		)
	return undefined
}
