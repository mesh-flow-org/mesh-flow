import { browseFolder, checkoutRepository } from '@mesh-flow/code-repository'
import { toPrompt, tool, type Tool } from '@mesh-flow/core'
import { z } from 'zod'
import { gitlabRemoteName, ProjectPath } from '../project-path.mts'
import { siteKey } from '../site.mts'
import { stubs } from '../stubs.mts'

/**
 * A GitLab project's default branch in the workspace, only to read: for an agent that has to see
 * the code before there is a plan. It has no branch to push: `push` and the merge request functions
 * take a `Repository` from `checkout`, not this. In a prompt it renders as where it is on disk.
 */
export interface BrowsedRepository {
	/** The GitLab the project is on, by its URL, such as `https://gitlab.example.com`. */
	readonly site: string
	/** The project's path, such as `team/api`. */
	readonly name: ProjectPath
	/** The branch that is checked out: the project's default branch on GitLab. */
	readonly defaultBranch: string
	/** The folder, relative to the workspace. */
	readonly path: string
	/** The folder on disk. */
	readonly directory: string
	[toPrompt](): string
}

/** What a browse tool takes: the project's path. */
export interface BrowseInput {
	readonly repository: ProjectPath
}

/**
 * The browse tool of the GitLab at `site`, which a connection hands out as its `browse`: see
 * `GitlabConnection.browse`.
 */
export function browseOn(site: string): Tool<BrowseInput, BrowsedRepository> {
	const key = siteKey(site)
	return tool('gitlabBrowse', {
		description:
			`Puts the default branch of a project of the GitLab at ${site} in the workspace, to read with the file tools. ` +
			'Returns the folder it is in. Nothing in it is pushed.',
		input: z.object({ repository: ProjectPath }),
		action: async ({ repository }, context): Promise<BrowsedRepository> => {
			const checkout = await checkoutRepository(
				{
					repository,
					folder: browseFolder(`${key}/${repository}`),
					remote: gitlabRemoteName(key, repository),
					clone: (input, cloneContext) => stubs.cloneRepository({ ...input, site }, cloneContext),
				},
				context,
			)
			const { defaultBranch, path, directory } = checkout
			return Object.freeze({
				site,
				name: repository,
				defaultBranch,
				path,
				directory,
				[toPrompt]: () => directory,
			})
		},
		describe: ({ repository }) => `Browsed ${repository}`,
	})
}
