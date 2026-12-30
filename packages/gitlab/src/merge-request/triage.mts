import { isGoneReply, triageItems, type PlannedChange as SharedPlannedChange, type TriageCodeHost } from '@mesh-flow/code-repository'
import type { Agent, Limit } from '@mesh-flow/core'
import type { Repository } from '../repository/repository.mts'
import { stubs } from '../stubs.mts'
import { ReviewItemId, type SiteMergeRequestReference, type ReviewItem } from '../tools/merge-request-tools.mts'
import { gitlabTerms } from './gitlab-terms.mts'

/** What `triage` takes besides the agent and the checkout. */
export interface TriageOptions {
	/** The merge request the items are on. */
	readonly mergeRequest: SiteMergeRequestReference
	/** The items to sort, as `review` hands them to its `comments` handler. */
	readonly comments: readonly ReviewItem[]
	/** The limit of the loop. Default: 10 minutes. */
	readonly limit?: Limit
}

/** An item that asks for a change, and what the agent said it will do about it. */
export type PlannedChange = SharedPlannedChange<ReviewItem>

/** `GitlabConnection.triage`, on the GitLab its checkout or merge request names: the connection's docs say what it does. */
export function triage(agent: Agent, repository: Repository, options: TriageOptions): Promise<readonly PlannedChange[]> {
	const { mergeRequest, comments } = options
	return triageItems(agent, repository, gitlabTriage(mergeRequest), {
		request: mergeRequest,
		comments,
		...(options.limit === undefined ? {} : { limit: options.limit }),
	})
}

/** How `triage` replies on GitLab. */
function gitlabTriage(mergeRequest: SiteMergeRequestReference): TriageCodeHost<ReviewItem> {
	return {
		terms: gitlabTerms,
		itemId: ReviewItemId,
		reply: async (item, body, stage) => ({
			gone: isGoneReply(
				await stubs.replyToReviewItem({
					site: mergeRequest.site,
					repository: mergeRequest.repository,
					number: mergeRequest.number,
					item: item.id,
					body,
					stage,
				}),
			),
		}),
	}
}
