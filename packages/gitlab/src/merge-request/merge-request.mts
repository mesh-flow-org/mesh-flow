import { decideOnEdit, type UpdateSkip, type ChangeText } from '@mesh-flow/code-repository'
import { toPrompt, type ToolContext } from '@mesh-flow/core'
import { sameProjectPath } from '../project-path.mts'
import { push } from '../repository/push.mts'
import type { Repository } from '../repository/repository.mts'
import { stubs } from '../stubs.mts'
import type { MergeRequestData, SiteMergeRequestReference } from '../tools/merge-request-tools.mts'
import { closingField } from './closing-reference.mts'
import type { MergeRequestContent } from './merge-request-text.mts'

/** A merge request, which renders as its URL in a prompt. */
export interface MergeRequest extends MergeRequestData {
	[toPrompt](): string
}

/** `GitlabConnection.openMergeRequest`, on the GitLab its checkout or merge request names: the connection's docs say what it does. */
export async function openMergeRequest(repository: Repository, content: MergeRequestContent, context?: ToolContext): Promise<MergeRequest> {
	const { basedOn } = content
	if (basedOn !== undefined) {
		// Written from a merge request of the checkout's project, on its GitLab.
		const reference = { site: repository.site, repository: basedOn.repository, number: basedOn.number }
		// Merged or closed meanwhile: nothing to push to, and its text stays.
		const current = await mergeRequest(reference, context)
		if (current.state === 'closed') return current
		await push(repository)({ message: content.title }, context)
		return updateMergeRequest(reference, content, context)
	}
	const { head } = await push(repository)({ message: content.title }, context)
	const data = await stubs.openMergeRequest(
		{
			site: repository.site,
			repository: repository.name,
			head: repository.branch,
			base: repository.defaultBranch,
			title: content.title,
			body: content.description,
			describedSha: content.describedSha ?? head,
			...closingField(content.closes),
		},
		context,
	)
	return mergeRequestOf(data)
}

/** A merge request after `updateMergeRequest`, with why nothing was written when nothing was. */
export interface UpdatedMergeRequest extends MergeRequest {
	/** Why nothing was written, when nothing was: see {@link UpdateSkip}. */
	readonly skipped?: UpdateSkip
}

/** `GitlabConnection.updateMergeRequest`, on the GitLab its checkout or merge request names: the connection's docs say what it does. */
export async function updateMergeRequest(
	reference: SiteMergeRequestReference,
	content: MergeRequestContent,
	context?: ToolContext,
): Promise<UpdatedMergeRequest> {
	const { basedOn } = content
	if (basedOn !== undefined && (!sameProjectPath(basedOn.repository, reference.repository) || basedOn.number !== reference.number))
		throw new Error(
			`The text was written from ${basedOn.repository}!${String(basedOn.number)}, not from ${reference.repository}!${String(reference.number)}.`,
		)
	let lastSeen: ChangeText | undefined = basedOn
	for (;;) {
		const decision = await decideOnEdit(() => mergeRequest(reference, context), content, lastSeen)
		if ('kept' in decision) return Object.freeze({ ...decision.kept, skipped: 'edited' as const })
		const { skipped, ...data } = await stubs.updateMergeRequest(
			{
				site: reference.site,
				repository: reference.repository,
				number: reference.number,
				title: content.title,
				body: content.description,
				...(content.describedSha === undefined ? {} : { describedSha: content.describedSha }),
				...closingField(content.closes),
				...(decision.seen === undefined ? {} : { seen: decision.seen }),
			},
			context,
		)
		// Edited between the last look and the write: look again, which asks the person.
		if (skipped !== 'edited') return Object.freeze({ ...mergeRequestOf(data), ...(skipped === undefined ? {} : { skipped }) })
		lastSeen = decision.seen
	}
}

/** `GitlabConnection.mergeRequest`, on the GitLab its checkout or merge request names: the connection's docs say what it does. */
export async function mergeRequest(reference: SiteMergeRequestReference, context?: ToolContext): Promise<MergeRequest> {
	return mergeRequestOf(
		await stubs.getMergeRequest({ site: reference.site, repository: reference.repository, number: reference.number }, context),
	)
}

/** The open merge request of the checkout's branch onto the default branch, when it has one. */
export async function findOpenMergeRequest(repository: Repository, context?: ToolContext): Promise<MergeRequest | undefined> {
	return branchMergeRequest(repository, 'opened', context)
}

/** `GitlabConnection.mergedMergeRequest`, on the GitLab its checkout or merge request names: the connection's docs say what it does. */
export async function mergedMergeRequest(repository: Repository, context?: ToolContext): Promise<MergeRequest | undefined> {
	return branchMergeRequest(repository, 'merged', context)
}

/** The checkout's branch's merge request onto the default branch in `state`, when it has one. */
async function branchMergeRequest(
	repository: Repository,
	state: 'opened' | 'merged',
	context?: ToolContext,
): Promise<MergeRequest | undefined> {
	const found = await stubs.findMergeRequest(
		{ site: repository.site, repository: repository.name, head: repository.branch, base: repository.defaultBranch, state },
		context,
	)
	return found === null ? undefined : mergeRequestOf(found)
}

/** A merge request's data as the value code gets, which renders as its URL in a prompt. */
export function mergeRequestOf(data: MergeRequestData): MergeRequest {
	return Object.freeze({ ...data, [toPrompt]: () => data.url })
}
