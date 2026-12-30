import { replyTool, type ReplyInput } from '@mesh-flow/code-repository'
import type { Tool } from '@mesh-flow/core'
import { stubs } from '../stubs.mts'
import { ReviewItemId, type MergeRequestReference, type ReplyOutcome } from '../tools/merge-request-tools.mts'

/** `GitlabConnection.reply`, on the GitLab its checkout or merge request names: the connection's docs say what it does. */
export function reply(on: MergeRequestReference): Tool<ReplyInput, ReplyOutcome> {
	return replyTool({
		on: `merge request ${on.repository}!${String(on.number)}`,
		item: ReviewItemId,
		replyToReviewItem: (answer, context) =>
			stubs.replyToReviewItem({ site: on.site, repository: on.repository, number: on.number, ...answer }, context),
	})
}
