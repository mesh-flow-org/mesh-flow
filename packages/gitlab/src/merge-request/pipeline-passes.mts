import { branchHeadOf, untilCompleted } from '@mesh-flow/code-repository'
import { check, type Check } from '@mesh-flow/core'
import type { Duration } from '@mesh-flow/duration'
import type { Repository } from '../repository/repository.mts'
import { stubs } from '../stubs.mts'
import type { MergeRequestReference } from '../tools/merge-request-tools.mts'

/** Options of `pipelinePasses`. */
export interface PipelinePassesOptions {
	/** How long to wait between looks while the pipeline runs. Default: 10 seconds. */
	readonly every?: Duration
	/**
	 * How long to wait for a pipeline to appear on a fresh commit before taking a project without CI
	 * for one whose pipeline passed. Default: 10 minutes.
	 */
	readonly appearWithin?: Duration
	/**
	 * How long looks at GitLab may keep failing, say while the network is down, before the check
	 * fails with the last error: once failed looks in a row, `every` apart, have covered
	 * `toleratedOutage`. Default: 10 minutes.
	 */
	readonly toleratedOutage?: Duration
	/**
	 * The checkout whose branch the merge request is of. With it, the commit looked at is the one last
	 * pushed from it, rather than the head GitLab shows, which can lag a few seconds behind a push: a
	 * check right after a push then waits for that commit's pipeline instead of reporting the last one's.
	 */
	readonly checkout?: Repository
}

/** `GitlabConnection.pipelinePasses`, on the GitLab its checkout or merge request names: the connection's docs say what it does. */
export function pipelinePasses(on: MergeRequestReference, options: PipelinePassesOptions = {}): Check {
	return check('pipeline', async (context) => {
		const where = { site: on.site, repository: on.repository, number: on.number }
		const failures = await untilCompleted(
			`pipeline of ${on.repository}!${String(on.number)}`,
			async () => {
				const sha =
					options.checkout === undefined
						? (await stubs.getMergeRequest(where, context)).head.sha
						: await branchHeadOf(options.checkout, true, context)
				return stubs.pipelineOnCommit({ site: on.site, repository: on.repository, sha, mergeRequest: on.number }, context)
			},
			options,
		)
		return failures.map((failure) => ({
			source: `pipeline: ${failure.stage}/${failure.name}`,
			message: failure.url === undefined ? failure.summary : `${failure.summary} (${failure.url})`,
		}))
	})
}
