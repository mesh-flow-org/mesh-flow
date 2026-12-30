import { watchReview } from '@mesh-flow/code-repository'
import type { ToolContext } from '@mesh-flow/core'
import type { Duration } from '@mesh-flow/duration'
import { stubs } from '../stubs.mts'
import type { MergeRequestReference, ReviewItem } from '../tools/merge-request-tools.mts'
import type { JobFailure } from '../tools/pipeline-tools.mts'
import { mergeRequestOf, type MergeRequest } from './merge-request.mts'

/** The pipeline of one commit failed. */
export interface PipelineFailed {
	readonly mergeRequest: MergeRequest
	readonly sha: string
	/** The jobs that failed, each with the reason GitLab gives and a link to its log. */
	readonly failures: readonly JobFailure[]
}

/** What `review` calls as a merge request's review goes on. Each handler finishes before the next event is looked at. */
export interface ReviewHandlers {
	/**
	 * New comments, on lines and on the merge request, coalesced per look, oldest first. What the
	 * run posted itself, and GitLab's system notes, are left out. Before the handler is called, each
	 * item gets 👀 on GitLab, and a "👀 Reading..." reply in its thread.
	 */
	readonly comments?: (comments: readonly ReviewItem[]) => Promise<unknown>
	/** The pipeline of the merge request's head commit came out failed. Once per commit. */
	readonly pipelineFailed?: (failed: PipelineFailed) => Promise<unknown>
}

/** Options of `review`. */
export interface ReviewOptions {
	/** How long to wait between looks. Default: 10 seconds. */
	readonly every?: Duration
	/**
	 * How long looks at GitLab may keep failing, say while the network is down, before `review`
	 * gives up with the last error: once failed looks in a row, `every` apart, have covered
	 * `toleratedOutage`. Only failures that may pass count; a bad token or a missing permission
	 * fails at once. Default: 10 minutes.
	 */
	readonly toleratedOutage?: Duration
}

/** How a review ended. */
export interface ReviewOutcome {
	readonly state: 'merged' | 'closed'
	readonly mergeRequest: MergeRequest
}

/** `GitlabConnection.review`, on the GitLab its checkout or merge request names: the connection's docs say what it does. */
export async function review(
	on: MergeRequestReference,
	handlers: ReviewHandlers,
	options: ReviewOptions = {},
	context?: ToolContext,
): Promise<ReviewOutcome> {
	const where = { site: on.site, repository: on.repository, number: on.number }
	const { pipelineFailed } = handlers
	const { state, request } = await watchReview<MergeRequest, ReviewItem, JobFailure>(
		{
			description: `review of ${on.repository}!${String(on.number)}`,
			read: async () => mergeRequestOf(await stubs.getMergeRequest(where, context)),
			activity: (since) => stubs.reviewActivity({ ...where, ...(since === undefined ? {} : { since }) }, context),
			showBeingRead: (items) => stubs.showBeingRead({ ...where, items: items.map((item) => item.id) }, context),
			checks: (sha) => stubs.pipelineOnCommit({ site: on.site, repository: on.repository, sha, mergeRequest: on.number }, context),
		},
		{
			...(handlers.comments === undefined ? {} : { comments: handlers.comments }),
			...(pipelineFailed === undefined ? {} : { failed: (mergeRequest, sha, failures) => pipelineFailed({ mergeRequest, sha, failures }) }),
		},
		options,
	)
	return { state, mergeRequest: request }
}
