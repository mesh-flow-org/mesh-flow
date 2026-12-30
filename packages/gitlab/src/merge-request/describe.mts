import { branchHeadTool, describeChange, type DescribeCodeHost } from '@mesh-flow/code-repository'
import type { Agent, Limit } from '@mesh-flow/core'
import { sameProjectPath } from '../project-path.mts'
import type { Repository } from '../repository/repository.mts'
import type { SiteMergeRequestReference } from '../tools/merge-request-tools.mts'
import { gitlabTerms } from './gitlab-terms.mts'
import { gitlabLayout } from './layout.mts'
import { MergeRequestText, type ClosesIssue, type MergeRequestContent } from './merge-request-text.mts'
import { findOpenMergeRequest, mergeRequest, type MergeRequest } from './merge-request.mts'

/** What `describe` takes besides the agent and the checkout. */
export interface DescribeOptions {
	/**
	 * The issue the branch resolves, which the agent reads for the why, and which the result closes.
	 * Pass it again when describing a merge request again, or the `Fixes` line is gone.
	 */
	readonly issue?: ClosesIssue
	/**
	 * The merge request the branch already has, to describe again: the agent starts from its title
	 * and description, for the branch as it was last pushed, and no loop runs when they already
	 * cover that commit. It has to be the merge request of the checkout's branch onto the default branch.
	 */
	readonly mergeRequest?: SiteMergeRequestReference
	/** The limit of the loop. Default: 10 minutes. */
	readonly limit?: Limit
}

/** `GitlabConnection.describe`, on the GitLab its checkout or merge request names: the connection's docs say what it does. */
export function describe(agent: Agent, repository: Repository, options: DescribeOptions = {}): Promise<MergeRequestContent> {
	return describeChange(agent, repository, gitlabDescribe, {
		...(options.issue === undefined ? {} : { closes: options.issue }),
		...(options.mergeRequest === undefined ? {} : { request: options.mergeRequest }),
		...(options.limit === undefined ? {} : { limit: options.limit }),
	})
}

/** How `describe` reads GitLab. */
const gitlabDescribe: DescribeCodeHost<Repository, MergeRequest, SiteMergeRequestReference> = {
	terms: gitlabTerms,
	layout: gitlabLayout,
	text: MergeRequestText,
	sameRepository: sameProjectPath,
	findOpen: (repository) => findOpenMergeRequest(repository),
	read: (reference) => mergeRequest(reference),
	head: (repository, pushed) => branchHeadTool(gitlabTerms, repository)({ pushed }),
}
