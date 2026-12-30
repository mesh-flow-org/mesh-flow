import { NotByConnector } from '@mesh-flow/code-repository'
import type { WebhookSignature } from '@mesh-flow/core'
import { SiteUrl } from '@mesh-flow/protocol'
import { z } from 'zod'
import { gitlabComUrl } from './site.mts'

/** How GitLab signs a delivery: the webhook's secret token itself, in `x-gitlab-token`. */
export const signature: WebhookSignature = Object.freeze({ scheme: 'secret-header', header: 'x-gitlab-token' })

/**
 * The header GitLab names each delivery in, the same on its retries and on a resend by hand, so a
 * redelivery reuses its run. GitLab sends it since 17.4; without it, the engine tells deliveries
 * apart by a hash of the body.
 */
export const deliveryHeader = 'idempotency-key'

/**
 * The options every GitLab webhook trigger gets: how GitLab signs a delivery, and the header that
 * names it. Spread them into a `webhook` trigger on one of the events here. Set the webhook's secret
 * with `mesh-flow webhook secret <webhook> --generate` and paste it into GitLab as the
 * webhook's secret token.
 *
 * @example
 * ```ts
 * import { webhook } from '@mesh-flow/core'
 * import { gitlab } from '@mesh-flow/gitlab/hooks'
 * import { release } from './workflows/release.mts'
 *
 * const merged = gitlab.public.mergeRequestEvent('merge').transform((event) => ({
 * 	repository: event.project.path_with_namespace,
 * }))
 * export const onMerge = webhook(release, merged, { name: 'release-on-merge', ...gitlab.triggerOptions })
 * ```
 */
export const triggerOptions = Object.freeze({ signature, deliveryHeader })

/**
 * A project in an event, from the GitLab at `site` only: its `web_url` has to start with the
 * site's URL, in the schema itself, so the engine skips a delivery from another GitLab before it
 * makes a sandbox.
 */
function projectOn(site: string) {
	return z.object({
		id: z.int(),
		path_with_namespace: z.string(),
		web_url: z.url().regex(new RegExp(`^${literalPattern(site)}/`), `Not a project on ${site}.`),
	})
}
type ProjectSchema = ReturnType<typeof projectOn>

/** The characters that mean something in a regular expression. */
const patternCharacters = /[.*+?^${}()|[\]\\]/g

/** A regular expression's source that matches `text` as it is. */
function literalPattern(text: string): string {
	return text.replaceAll(patternCharacters, '\\$&')
}

const User = z.object({ username: z.string() })
const MergeRequest = z.object({
	iid: z.int().positive(),
	title: z.string(),
	url: z.url(),
	source_branch: z.string(),
	target_branch: z.string(),
	state: z.string(),
})

/** What happened to a merge request, as GitLab's `merge_request` event names it. */
export type MergeRequestAction = 'open' | 'reopen' | 'update' | 'approved' | 'unapproved' | 'merge' | 'close'

/** How a pipeline ended, as GitLab's `pipeline` event says it. */
export type PipelineStatus = 'success' | 'failed' | 'canceled'

function mergeRequestEvent(project: ProjectSchema, action?: MergeRequestAction) {
	return z.object({
		object_kind: z.literal('merge_request'),
		user: User,
		project,
		object_attributes: MergeRequest.extend({ action: action === undefined ? z.string() : z.literal(action) }),
	})
}
export type MergeRequestEvent = z.infer<ReturnType<typeof mergeRequestEvent>>

function mergeRequestNote(project: ProjectSchema) {
	return z.object({
		object_kind: z.literal('note'),
		user: User,
		project,
		object_attributes: z.object({
			id: z.int(),
			note: NotByConnector,
			noteable_type: z.literal('MergeRequest'),
			url: z.url(),
			discussion_id: z.string().optional(),
		}),
		merge_request: MergeRequest.omit({ url: true, state: true }).extend({ url: z.url().optional() }),
	})
}
export type MergeRequestNote = z.infer<ReturnType<typeof mergeRequestNote>>

function pipelineEvent(project: ProjectSchema, status?: PipelineStatus) {
	return z.object({
		object_kind: z.literal('pipeline'),
		project,
		object_attributes: z.object({
			id: z.int(),
			ref: z.string(),
			sha: z.string(),
			status: status === undefined ? z.string() : z.literal(status),
		}),
		merge_request: z.object({ iid: z.int().positive(), url: z.url() }).nullable().optional(),
	})
}
export type PipelineEvent = z.infer<ReturnType<typeof pipelineEvent>>

/**
 * The webhook events of one GitLab, as zod schemas for `webhook` triggers with
 * {@link triggerOptions}. A delivery from a project on another GitLab doesn't fit any of them, so
 * the engine skips it before it makes a sandbox.
 */
export interface GitlabHooks {
	/** The GitLab's URL, such as `https://gitlab.example.com`, without a slash at the end. */
	readonly url: string

	/**
	 * The `merge_request` event. With `action`, only that action fits, such as `open` or `merge`: the
	 * filter is in the structure, so the engine skips other deliveries before it makes a sandbox.
	 *
	 * @param action - The one action to take deliveries of. Default: every action.
	 * @returns The schema, for a `webhook` trigger with {@link triggerOptions}.
	 *
	 * @example
	 * ```ts
	 * const opened = companyGitlab.mergeRequestEvent('open').transform((event) => ({
	 * 	repository: event.project.path_with_namespace,
	 * 	number: event.object_attributes.iid,
	 * }))
	 * webhook(review, opened, { name: 'review-on-open', ...gitlab.triggerOptions })
	 * ```
	 */
	readonly mergeRequestEvent: (action?: MergeRequestAction) => ReturnType<typeof mergeRequestEvent>

	/**
	 * The `note` event for a comment on a merge request, on a line or on the merge request itself. A
	 * comment on an issue, a commit or a snippet doesn't fit, and neither does a note a connector wrote,
	 * such as the run's own replies, so the engine skips them before it makes a sandbox.
	 *
	 * @example
	 * ```ts
	 * const noted = companyGitlab.mergeRequestNote.transform((event) => ({
	 * 	repository: event.project.path_with_namespace,
	 * 	number: event.merge_request.iid,
	 * }))
	 * webhook(answer, noted, { name: 'answer-on-note', ...gitlab.triggerOptions })
	 * ```
	 */
	readonly mergeRequestNote: ReturnType<typeof mergeRequestNote>

	/**
	 * The `pipeline` event. With `status`, only pipelines that ended with that status fit, such as
	 * `failed`. Pipelines of the default branch and of tags fit too. A workflow that should only see
	 * merge request pipelines extends the schema with a `merge_request` object, as the example shows.
	 *
	 * @param status - The one status to take deliveries of. Default: every status, also of pipelines
	 * that are still running.
	 * @returns The schema, for a `webhook` trigger with {@link triggerOptions}.
	 *
	 * @example
	 * ```ts
	 * const failed = companyGitlab
	 * 	.pipelineEvent('failed')
	 * 	.extend({ merge_request: z.object({ iid: z.int().positive() }) })
	 * 	.transform((event) => ({ repository: event.project.path_with_namespace, branch: event.object_attributes.ref }))
	 * webhook(fixPipeline, failed, { name: 'fix-failed-pipeline', ...gitlab.triggerOptions })
	 * ```
	 */
	readonly pipelineEvent: (status?: PipelineStatus) => ReturnType<typeof pipelineEvent>
}

/**
 * Which GitLab {@link connect} gives the events of: as `gitlab.connect` in `@mesh-flow/gitlab`
 * takes it, so one value serves both.
 */
export interface ConnectOptions {
	/** Where the GitLab is, such as `https://gitlab.example.com`. */
	readonly url: string
	/** The OAuth application workflows sign in with; webhooks don't use it. */
	readonly clientId?: string
}

/**
 * The webhook events of the GitLab at `options.url`, the same GitLab its workflows connect to with
 * `gitlab.connect` in `@mesh-flow/gitlab`.
 *
 * @param options - `url`: where the GitLab is.
 * @returns The events, each a zod schema for a `webhook` trigger.
 * @throws When `options.url` isn't an https URL of a site (or http on this machine), such as one with a
 * password or a query in it, or is gitlab.com: use `gitlab.public`.
 *
 * @example
 * ```ts
 * import { webhook } from '@mesh-flow/core'
 * import { gitlab } from '@mesh-flow/gitlab/hooks'
 * import { release } from './workflows/release.mts'
 *
 * const companyGitlab = gitlab.connect({ url: 'https://gitlab.example.com' })
 * const merged = companyGitlab.mergeRequestEvent('merge').transform((event) => ({
 * 	repository: event.project.path_with_namespace,
 * }))
 * export const onMerge = webhook(release, merged, { name: 'release-on-merge', ...gitlab.triggerOptions })
 * ```
 */
export function connect({ url }: ConnectOptions): GitlabHooks {
	// One way of writing a site, as `gitlab.connect` keeps it, so the two agree on which GitLab it is.
	const site = SiteUrl.parse(url)
	if (site === gitlabComUrl) throw new Error(`Use gitlab.public for ${gitlabComUrl}, not gitlab.connect.`)
	return hooksOf(site)
}

/** The webhook events of `site`, a GitLab's URL as `SiteUrl` keeps it. */
function hooksOf(site: string): GitlabHooks {
	const project = projectOn(site)
	return Object.freeze<GitlabHooks>({
		url: site,
		mergeRequestEvent: (action) => mergeRequestEvent(project, action),
		mergeRequestNote: mergeRequestNote(project),
		pipelineEvent: (status) => pipelineEvent(project, status),
	})
}

/**
 * The webhook events of gitlab.com, for workflows that use `gitlab.public`.
 *
 * @example
 * ```ts
 * const merged = gitlab.public.mergeRequestEvent('merge').transform((event) => ({
 * 	repository: event.project.path_with_namespace,
 * }))
 * export const onMerge = webhook(release, merged, { name: 'release-on-merge', ...gitlab.triggerOptions })
 * ```
 */
const publicHooks: GitlabHooks = hooksOf(gitlabComUrl)
export { publicHooks as public }
