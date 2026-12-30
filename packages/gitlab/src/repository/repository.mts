import { BranchName, checkoutFolder, checkoutRepository, type Checkout } from '@mesh-flow/code-repository'
import { tool, type Tool } from '@mesh-flow/core'
import { z } from 'zod'
import { gitlabRemoteName, ProjectPath } from '../project-path.mts'
import { siteKey } from '../site.mts'
import { stubs } from '../stubs.mts'

/**
 * A checkout of a GitLab project in the workspace, on a branch. In a prompt it renders as where it
 * is on disk, so the agent finds it from any directory, including inside another checkout.
 */
export interface Repository extends Checkout {
	/** The GitLab the project is on, by its URL, such as `https://gitlab.example.com`. */
	readonly site: string
	/** The project's path, such as `team/api`. */
	readonly name: ProjectPath
	readonly branch: BranchName
	readonly defaultBranch: BranchName
}

/** What a checkout tool takes: the project's path and the branch to work on. */
export interface CheckoutInput {
	readonly repository: ProjectPath
	readonly branch: BranchName
}

/**
 * The checkout tool of the GitLab at `site`, which a connection hands out as its `checkout`: see
 * `GitlabConnection.checkout`.
 */
export function checkoutOn(site: string): Tool<CheckoutInput, Repository> {
	const key = siteKey(site)
	return tool('gitlabCheckout', {
		description: `Checks a project of the GitLab at ${site} out into the workspace, on a branch`,
		input: z.object({ repository: ProjectPath, branch: BranchName }),
		action: async (input, context): Promise<Repository> => {
			const checkout = await checkoutRepository(
				{
					...input,
					folder: checkoutFolder(`${key}/${input.repository}`),
					remote: gitlabRemoteName(key, input.repository),
					clone: (clone, cloneContext) => stubs.cloneRepository({ ...clone, site }, cloneContext),
				},
				context,
			)
			// A spread keeps the checkout's render function, a property of its own.
			return Object.freeze({ ...checkout, site })
		},
	})
}
