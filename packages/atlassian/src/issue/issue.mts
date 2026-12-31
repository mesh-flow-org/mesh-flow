import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tool, toPrompt, workspace, type Tool, type ToolContext } from '@mesh-flow/core'
import { z } from 'zod'
import { stubs } from '../stubs.mts'
import { IssueKey } from '../tools/issue-key.mts'
import type { IssueData, PostedComment } from '../tools/issue-tools.mts'
import { issueMarkdownOf } from './markdown.mts'

/**
 * Names an issue by its key, such as `PROJ-123`: a zod schema, for the `key` parameter of a
 * workflow, or for checking a key that came from elsewhere.
 *
 * @example A workflow parameter
 * ```ts
 * export const develop = workflow('develop', { key: jira.key }, async ({ parameters }) => {
 * 	const story = await companyAtlassian.jira.collect(parameters.key)
 * })
 * ```
 *
 * @example Checking a key
 * ```ts
 * const parsed = jira.key.safeParse(input)
 * if (!parsed.success) throw new Error(`${input} is not a Jira issue key, such as PROJ-123.`)
 * ```
 */
export const key = IssueKey

/**
 * The parameters of a workflow that works on one Jira issue, `{ key }`, so a workflow declares
 * them in one word and a Jira's `onIssueLabeled` trigger can start it. Add parameters of your own
 * next to it with a spread; `onIssueLabeled` starts a workflow only while the others are optional.
 *
 * @example
 * ```ts
 * import { JiraIssueParameters } from '@mesh-flow/atlassian'
 * import { workflow } from '@mesh-flow/core'
 * import { z } from 'zod'
 * import { companyAtlassian } from '../sites/atlassian/hosts.mts'
 *
 * export const develop = workflow('develop', JiraIssueParameters, async ({ parameters }) => {
 * 	const story = await companyAtlassian.jira.collect(parameters.key)
 * })
 *
 * export const estimate = workflow('estimate', { ...JiraIssueParameters, team: z.string().optional() }, async ({ parameters }) => {
 * 	// ...
 * })
 * ```
 */
export const JiraIssueParameters = Object.freeze({ key: IssueKey })
export type JiraIssueParameters = typeof JiraIssueParameters

/**
 * An issue, by its key, such as `PROJ-123`, or anything with a `key`, such as an issue collected
 * before. One a connection gave also has its `site`, which has to be the connection's.
 */
export type IssueReference = IssueKey | { readonly key: IssueKey; readonly site?: string }

/** Where collected issues are dumped, for agents to read. */
const issuesFolder = workspace.folder('jira', { description: 'the Jira issues this run read, one Markdown file each' })

/**
 * A collected issue: what Jira has, and its Markdown dump in the workspace, which is how it appears
 * in a prompt. Its attachments carry no bytes: the images are files next to the dump, and an
 * attachment's `file` is where, relative to the dump's folder.
 */
export interface JiraIssue extends IssueData {
	/** The Jira it is on, by the URL of its connection. */
	readonly site: string
	/** The dump, relative to the workspace. */
	readonly path: string
	/** The dump's absolute path, which is how it renders in a prompt. */
	[toPrompt](): string
}

/** What a comment takes besides the issue and its body. */
export interface CommentOptions {
	/**
	 * Names the comment within the issue, such as `status` or `mr-team/api`, so a later comment with
	 * the same key replaces it.
	 */
	readonly key?: string
}

/** Collects an issue of the Jira at `site`: see `JiraConnection.collect`. */
export async function collect(site: string, issue: IssueKey, context?: ToolContext): Promise<JiraIssue> {
	const { attachments, ...data } = await stubs.getIssue({ site, key: issue }, context)
	const file = workspace.file(`${issuesFolder.path}/${data.key}.md`)
	const location = file.location()
	// The images go next to the Markdown, which links to them by these paths.
	const folder = path.dirname(location)
	for (const { file: relative, data: base64 } of attachments) {
		if (relative === undefined || base64 === undefined) continue
		const image = path.resolve(folder, relative)
		if (!image.startsWith(path.join(folder, data.key) + path.sep))
			throw new Error(`${data.key}'s attachment ${relative} would be written outside its folder.`)
		await mkdir(path.dirname(image), { recursive: true })
		await writeFile(image, Buffer.from(base64, 'base64'))
	}
	const collected = { ...data, attachments: attachments.map(({ data: _bytes, ...attachment }) => attachment) }
	await file.write(issueMarkdownOf(collected))
	return Object.freeze({ ...collected, site, path: file.path, [toPrompt]: () => location })
}

/** The dump tool of the Jira at `site`: see `JiraConnection.dump`. */
export function dumpOn(site: string): Tool<{ key: IssueKey }, { path: string }> {
	return tool('jiraDump', {
		description: `Writes a Jira issue of ${site}, with its comments, links and subtasks, as Markdown into the workspace and returns the file`,
		input: z.object({ key: IssueKey }),
		action: async ({ key: issueKey }, context) => ({ path: (await collect(site, issueKey, context))[toPrompt]() }),
	})
}

/** Comments on an issue of the Jira at `site`: see `JiraConnection.comment`. */
export function comment(
	site: string,
	issue: IssueKey,
	body: string,
	options: CommentOptions,
	context?: ToolContext,
): Promise<PostedComment> {
	return stubs.commentOnIssue({ site, key: issue, body, ...(options.key === undefined ? {} : { commentKey: options.key }) }, context)
}

/** Moves an issue of the Jira at `site` to `status`: see `JiraConnection.transition`. */
export async function transition(
	site: string,
	issue: IssueKey,
	status: string,
	context?: ToolContext,
): Promise<{ readonly moved: boolean }> {
	const { moved } = await stubs.transitionIssue({ site, key: issue, status }, context)
	return { moved }
}
