import { pushCheckout, type Pushed } from '@mesh-flow/code-repository'
import { tool, type Tool } from '@mesh-flow/core'
import { z } from 'zod'
import { stubs } from '../stubs.mts'
import type { Repository } from './repository.mts'

export type { Pushed }

/** `GitlabConnection.push`, on the GitLab its checkout or merge request names: the connection's docs say what it does. */
export function push(repository: Repository): Tool<{ message: string }, Pushed> {
	return tool('push', {
		description: `Commits every change in ${repository.directory} with the message and pushes the branch to GitLab`,
		input: z.object({ message: z.string().min(1).describe('The commit message: what changed, and why') }),
		action: ({ message }, context) =>
			pushCheckout(
				repository,
				message,
				(input, pushContext) => stubs.pushBundle({ ...input, site: repository.site }, pushContext),
				context,
			),
	})
}
