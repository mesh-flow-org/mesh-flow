import { BranchName } from '@mesh-flow/code-repository'
import { z } from 'zod'
import { ProjectPath } from '../project-path.mts'
import { GitlabSiteUrl } from '../site.mts'

/** A repository, a GitLab project, as a search finds it. */
export const FoundRepository = z.object({
	repository: ProjectPath,
	name: z.string(),
	description: z.string(),
	url: z.url(),
	/** Absent for a project without commits. */
	defaultBranch: BranchName.optional(),
})
export type FoundRepository = z.infer<typeof FoundRepository>

/** The most repositories a search lists: one page of GitLab's list. */
const maxSearchLimit = 100

/** How many repositories a search lists when no limit is given. */
const defaultSearchLimit = 20

/**
 * Searches on the host the GitLab projects the user of the token is a member of, by words in their
 * name, path or description: a tool for agents that have to find where a change goes, and a
 * function for code. Each comes with its path, which a connection's `checkout` takes as its `repository`.
 */
export const searchRepositories = {
	name: 'gitlabSearchRepositories',
	description: 'Searches the GitLab projects the user of the token is a member of by name, path or description',
	input: z.object({
		site: GitlabSiteUrl,
		query: z.string().min(1).describe('Words in the name, path or description'),
		limit: z.int().min(1).max(maxSearchLimit).default(defaultSearchLimit).describe('The most repositories to list'),
	}),
	output: z.object({ repositories: z.array(FoundRepository), more: z.boolean() }),
}

/** A line of code a search found, with where it is. */
export const CodeMatch = z.object({
	repository: ProjectPath,
	/** The file, relative to the project's root. */
	path: z.string(),
	/** The line the text starts at, from 1. */
	startLine: z.int().min(1),
	/** The lines GitLab found, as it cut them out of the file. */
	text: z.string(),
})
export type CodeMatch = z.infer<typeof CodeMatch>

/**
 * What a code search gives: the lines it found, and whether more match, or why GitLab didn't search,
 * such as a GitLab that only searches code in one project at a time.
 */
export const CodeSearchResult = z.discriminatedUnion('searched', [
	z.object({ searched: z.literal(true), matches: z.array(CodeMatch), more: z.boolean() }),
	z.object({ searched: z.literal(false), reason: z.string() }),
])
export type CodeSearchResult = z.infer<typeof CodeSearchResult>

/**
 * Searches the code on the default branch of the GitLab projects the user of the token can read,
 * in one project or, on a GitLab with advanced search or exact code search, in all of them: a tool
 * for agents that have to find where something lives before they browse a project, and a function
 * for code.
 */
export const searchCode = {
	name: 'gitlabSearchCode',
	description: 'Searches the code on the default branch of a GitLab project, or of every project the token can read',
	input: z.object({
		site: GitlabSiteUrl,
		query: z.string().min(1).describe("The words to look for. GitLab's filters work too, such as `filename:*.cs`"),
		repository: ProjectPath.optional().describe('The project to search in, by its path. Without it, every project is searched'),
		limit: z.int().min(1).max(maxSearchLimit).default(defaultSearchLimit).describe('The most lines to list'),
	}),
	output: CodeSearchResult,
}
