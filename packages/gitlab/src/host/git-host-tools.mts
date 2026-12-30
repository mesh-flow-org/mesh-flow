import { hostTool, type HostTool } from '@mesh-flow/gateway'
import { cloneRepository, pushBundle } from '../tools/git-tools.mts'
import type { GitRemotes } from './git-remote.mts'

/** The host halves of the git tools, each on the clones of the site its call names: they hold the token, the sandbox holds the commits. */
export function gitHostTools(remotes: GitRemotes): HostTool[] {
	return [
		hostTool(cloneRepository, async ({ site, repository, branch }, context) => {
			const fetched = await remotes(site, context).fetchBundle(repository, branch, context)
			return { bundle: fetched.bundle.toString('base64'), defaultBranch: fetched.defaultBranch, branchExists: fetched.branchExists }
		}),
		hostTool(pushBundle, async ({ site, repository, branch, bundle }, context) => ({
			head: await remotes(site, context).pushBundle(repository, branch, Buffer.from(bundle, 'base64'), context),
		})),
	]
}
