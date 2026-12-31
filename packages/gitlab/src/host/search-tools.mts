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
			try {
				const { items, more } = await client.firstPage(path, ApiBlob, limit, { scope: 'blobs', search: query })
				const paths = projectPaths(client, repository)
				const matches = await Promise.all(
					items.map(async (blob) => ({
						repository: await paths(blob.project_id),
						path: blob.path,
						startLine: Math.max(1, blob.startline),
						text: blob.data,
					})),
				)
				return { searched: true, matches, more }
			} catch (error) {
				const reason = notSearched(error, site, repository)
				if (reason === undefined) throw error
				return { searched: false, reason }
			}
		}),
	]
}

/**
 * The path of each project a code search found, by its id: the project searched in, or asked of
 * GitLab once per id.
 */
function projectPaths(client: GitlabClient, repository: string | undefined): (id: number) => Promise<string> {
	const known = new Map<number, Promise<string>>()
	return (id) => {
		if (repository !== undefined) return Promise.resolve(repository)
		const asked =
			known.get(id) ?? client.request('GET', `/projects/${String(id)}`, ApiProjectPath).then((project) => project.path_with_namespace)
		known.set(id, asked)
		return asked
	}
}

/**
 * Why GitLab didn't search, when that's something the agent can work around: a project it doesn't
 * have, or a GitLab that only searches code one project at a time, without advanced search or
 * exact code search. Anything else is left to throw.
 */
function notSearched(error: unknown, site: string, repository: string | undefined): string | undefined {
	if (repository !== undefined && isGone(error))
		return `The GitLab at ${site} has no project ${repository}, or the token can't read it. Find its path with the project search.`
	const refused = error instanceof GitlabRequestError && (error.status === badRequest || error.status === forbidden)
	if (repository === undefined && refused)
		return (
			`The GitLab at ${site} only searches code in one project at a time, as it has no advanced search or exact code search. ` +
			`Search one project by its repository. ${error.message}`
		)
	return undefined
}
