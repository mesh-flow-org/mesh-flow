import {
	defaultAppearWithin,
	defaultLookEvery,
	defaultToleratedOutage,
	lookBudget,
	polledLook,
	type LookBudget,
} from '@mesh-flow/code-repository'
import type { ToolContext } from '@mesh-flow/core'
import { duration, type Duration } from '@mesh-flow/duration'
import { stubs } from '../stubs.mts'
import type { MergeRequestReference } from '../tools/merge-request-tools.mts'
import type { PackageType, PublishedPackage } from '../tools/pipeline-tools.mts'

/** How long GitLab may take to process uploaded packages, when no duration is given. */
const defaultProcessWithin = duration.of('10m')

/** Options of `publishedPackages`. */
export interface PublishedPackagesOptions {
	/** How long to wait between looks while the pipeline runs. Default: 10 seconds. */
	readonly every?: Duration
	/** How long to wait for the pipeline of the merge to appear. Default: 10 minutes. */
	readonly appearWithin?: Duration
	/** How long GitLab may take to process the packages the pipeline uploaded. Default: 10 minutes. */
	readonly processWithin?: Duration
	/**
	 * How long looks at GitLab may keep failing before `publishedPackages` fails with the last error.
	 * Default: 10 minutes.
	 */
	readonly toleratedOutage?: Duration
}

/** How `processedPackages` waits for GitLab to process a pipeline's packages. */
interface ProcessedPackagesOptions {
	/** Waits before the next look, in the waiting bar of the watch. */
	readonly pause: () => Promise<void>
	/** Whether the packages may still be processing for another look. */
	readonly mayProcess: LookBudget
	/** The pipeline, for the error when processing takes too long. */
	readonly url: string
}

/**
 * The packages a pipeline published, once GitLab processed them all: it reads a NuGet package's
 * name and version after the upload, in the background. Fails when that takes longer than
 * `processing` has looks for.
 */
async function processedPackages(
	list: () => Promise<{ readonly packages: readonly PublishedPackage[]; readonly processing: number }>,
	{ pause, mayProcess, url }: ProcessedPackagesOptions,
): Promise<readonly PublishedPackage[]> {
	for (;;) {
		const { packages, processing } = await list()
		if (processing === 0) return packages
		if (!mayProcess()) throw new Error(`GitLab is still processing ${String(processing)} package(s) of ${url}.`)
		await pause()
	}
}

/** `GitlabConnection.publishedPackages`, on the GitLab its checkout or merge request names: the connection's docs say what it does. */
export async function publishedPackages(
	on: MergeRequestReference,
	type: PackageType,
	options: PublishedPackagesOptions = {},
	context?: ToolContext,
): Promise<readonly PublishedPackage[]> {
	const every = options.every ?? defaultLookEvery
	const pipelineMayAppear = lookBudget(options.appearWithin ?? defaultAppearWithin, every)
	const mayProcess = lookBudget(options.processWithin ?? defaultProcessWithin, every)
	const description = `packages published by the merge of ${on.repository}!${String(on.number)}`
	const { look, pause } = polledLook(description, { every, toleratedOutage: options.toleratedOutage ?? defaultToleratedOutage })
	const merged = await look(() => stubs.getMergeRequest({ site: on.site, repository: on.repository, number: on.number }, context))
	if (!merged.merged || merged.mergedSha === undefined) throw new Error(`${merged.url} isn't merged, so it published nothing.`)
	const { mergedSha } = merged
	for (;;) {
		const pipeline = await look(() =>
			stubs.pipelineOnCommit({ site: on.site, repository: on.repository, sha: mergedSha, ref: merged.base }, context),
		)
		if (pipeline.status === 'completed' && pipeline.pipeline !== undefined) {
			if (pipeline.failures.length > 0)
				throw new Error(`The pipeline of the merge of ${merged.url} failed (${pipeline.pipeline.url}), so its packages aren't published.`)
			if (pipeline.pipeline.waitsOnManualJob)
				throw new Error(
					`The pipeline of the merge of ${merged.url} waits for a person to start a job (${pipeline.pipeline.url}), so its packages may not be published yet.`,
				)
			const { id, url } = pipeline.pipeline
			return processedPackages(
				() => look(() => stubs.pipelinePackages({ site: on.site, repository: on.repository, pipeline: id, type }, context)),
				{
					pause,
					mayProcess,
					url,
				},
			)
		}
		if (pipeline.status === 'none' && !pipelineMayAppear())
			throw new Error(`No pipeline ran on the merge of ${merged.url} (${mergedSha}), so it published nothing.`)
		await pause()
	}
}
