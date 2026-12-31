import { connectorSite, type Tool, type ToolContext } from '@mesh-flow/core'
import { collect, comment, dumpOn, transition, type CommentOptions, type IssueReference, type JiraIssue } from './issue/issue.mts'
import { searchOn, type IssueSearchInput, type IssueSearchOutput } from './issue/search.mts'
import { atlassianConnector, atlassianSite, otherSite } from './site.mts'
import type { IssueKey } from './tools/issue-key.mts'
import type { PostedComment } from './tools/issue-tools.mts'

/**
 * One Jira, as workflow code reaches it: `jira.connect({ url })`. Everything a workflow does on that
 * Jira goes through it, and an issue it collected remembers its Jira: handing one to the
 * connection of another Jira throws. Its host tools only reach this site, with this site's own
 * credentials. Two connections' tools can't share one loop, as they have the same names.
 */
export interface JiraConnection {
	/** The Jira's URL, such as `https://jira.example.com`, without a slash at the end. */
	readonly url: string

	/**
	 * Collects an issue: reads it from Jira, with its comments, links, subtasks and attachments, and
	 * writes it as Markdown into `jira/<key>.md` in the workspace, with its facts as frontmatter. Its
	 * image attachments on the site are downloaded next to it, into `jira/<key>/`, up to a size limit
	 * per image and per issue, and the Markdown links to them there; larger images and other files
	 * are listed with their URL. A mention reads as `` `@mention({ name, email, id })` ``, without
	 * the email when the site keeps it private. The whole of what an agent reads is in
	 * `test/jira.spec.md` in the repository:
	 * https://github.com/mesh-flow-org/mesh-flow/blob/main/packages/atlassian/test/jira.spec.md
	 *
	 * Collecting an issue again writes it again, as it is in Jira by then. Runs on the host, through
	 * the gateway, so the token never reaches the sandbox.
	 *
	 * In a prompt the result renders as the Markdown file's absolute path, so the agent reads as much of
	 * it as it needs, also from inside a checkout. In code, its fields are what Jira has, ready to use.
	 *
	 * @param issue - The issue's key, such as `PROJ-123`, or anything with a `key`, such as an issue
	 * collected before.
	 * @param context - Leave it out in workflow code, where the run's signal stops the call. Pass the
	 * context a tool's action got when you call this from a tool of your own.
	 * @returns The issue, with `path` the Markdown file relative to the workspace.
	 * @throws When the issue was collected from another Jira, and when Jira has no such issue, or the
	 * token can't read it.
	 *
	 * @example From code
	 * ```ts
	 * const story = await companyJira.collect(parameters.key)
	 * if (story.labels.includes('blocked')) return
	 * const linked = story.links.filter((link) => link.relation === 'is blocked by' && link.status !== 'Done')
	 * if (linked.length > 0) await companyJira.comment(story, `Waiting on ${linked.map((link) => link.key).join(', ')}.`)
	 * ```
	 *
	 * @example In a prompt
	 * ```ts
	 * const story = await companyJira.collect(parameters.key)
	 * const research = await researcher.loop`Research ${story}, then hand in with ${succeed(Research)}.`
	 * ```
	 */
	readonly collect: (issue: IssueReference, context?: ToolContext) => Promise<JiraIssue>

	/**
	 * The agent's form of `collect`: dumps an issue to Markdown in the workspace and returns
	 * `{ path }`, the dump's absolute path, for an agent that found the issue with `search` or in a
	 * link and wants to read it. Code that wants the issue's fields calls `collect` instead.
	 *
	 * Input: `{ key }`, the issue's key, such as `PROJ-123`.
	 *
	 * @throws When Jira has no such issue, or the token can't read it.
	 *
	 * @example From code
	 * ```ts
	 * const { path } = await companyJira.dump({ key: 'PROJ-123' })
	 * ```
	 *
	 * @example For an agent
	 * ```ts
	 * await researcher.loop`Research ${story}. Find related issues with ${companyJira.search} and read the ones that matter with ${companyJira.dump}.`
	 * ```
	 */
	readonly dump: Tool<{ key: IssueKey }, { path: string }>

	/**
	 * Searches Jira with JQL: a tool for agents, and a function for code. Returns each issue's key,
	 * summary, status, type and URL, and whether more issues match than came back; `dump` and
	 * `collect` read one in full.
	 *
	 * Input: `{ jql, limit? }`. `jql` is any JQL query Jira takes, such as
	 * `project = PROJ AND labels = web`; `limit` is how many issues come back, 20 by default and 100
	 * at most. Results come in Jira's order, so put an `ORDER BY` in the query when the order matters.
	 *
	 * @throws When Jira turns the query down, such as for a field it doesn't know.
	 *
	 * @example From code
	 * ```ts
	 * const limit = 50
	 * const { issues, more } = await companyJira.search({ jql: `parent = ${story.key} AND statusCategory != Done`, limit })
	 * for (const subtask of issues) await companyJira.transition(subtask, 'In Progress')
	 * if (more) await companyJira.comment(story, `More than ${String(limit)} open subtasks: the rest wait for the next run.`, { key: 'subtasks' })
	 * ```
	 *
	 * @example For an agent
	 * ```ts
	 * await researcher.loop`Research ${story}. Find related issues with ${companyJira.search} and read them with ${companyJira.dump}.`
	 * ```
	 */
	readonly search: Tool<IssueSearchInput, IssueSearchOutput>

	/**
	 * Comments on an issue, in Markdown, which is turned into what the site takes: Atlassian's document
	 * format on Cloud, wiki markup on Data Center. Every comment ends in a footer that names mesh-flow
	 * and the run, so a reader knows where it came from.
	 *
	 * With a `key`, commenting again with the same key updates the earlier comment instead of adding a
	 * new one, so a rerun, or a status that changes as the run goes on, keeps one comment. Without one,
	 * every call adds a comment.
	 *
	 * @param issue - The issue's key, such as `PROJ-123`, or anything with a `key`, such as an issue
	 * collected before.
	 * @param body - The comment, in Markdown.
	 * @param options - `key`: names the comment within the issue, so a later comment with the same key
	 * replaces it.
	 * @param context - Leave it out in workflow code, where the run's signal stops the call. Pass the
	 * context a tool's action got when you call this from a tool of your own.
	 * @returns The comment's id and its URL.
	 * @throws When the issue was collected from another Jira, and when Jira has no such issue, or the
	 * token may not comment on it.
	 *
	 * @example A comment per run step, kept up to date
	 * ```ts
	 * await companyJira.comment(story, 'Picked up: researching.', { key: 'status' })
	 * // ...
	 * await companyJira.comment(story, `Merge requests are open:\n\n${links.join('\n')}`, { key: 'status' })
	 * ```
	 *
	 * @example A comment of its own
	 * ```ts
	 * const { url } = await companyJira.comment('PROJ-123', `Released in **${version}**.`)
	 * ```
	 */
	readonly comment: (issue: IssueReference, body: string, options?: CommentOptions, context?: ToolContext) => Promise<PostedComment>

	/**
	 * Moves an issue to `status`, such as `In Progress`, through the transition of its workflow that
	 * leads there. Status names are compared without regard to case. Does nothing when the issue
	 * already has that status, so a rerun is safe.
	 *
	 * @param issue - The issue's key, such as `PROJ-123`, or anything with a `key`, such as an issue
	 * collected before.
	 * @param status - The status to move to, by its name on the board.
	 * @param context - Leave it out in workflow code, where the run's signal stops the call. Pass the
	 * context a tool's action got when you call this from a tool of your own.
	 * @returns `{ moved: true }` when the issue was moved, `{ moved: false }` when it already had the status.
	 * @throws When the issue was collected from another Jira; when no transition leads to `status`
	 * from where the issue is, naming the statuses it can move to; and when Jira has no such issue.
	 *
	 * @example
	 * ```ts
	 * const { moved } = await companyJira.transition(story, 'In Progress')
	 * if (moved) await companyJira.comment(story, 'Picked up by mesh-flow.', { key: 'status' })
	 * ```
	 */
	readonly transition: (issue: IssueReference, status: string, context?: ToolContext) => Promise<{ readonly moved: boolean }>
}

/** Which Jira {@link connect} reaches. */
export interface JiraConnectOptions {
	/**
	 * Where the Jira is: an Atlassian Cloud site, such as `https://example.atlassian.net`, or a Data
	 * Center site, such as `https://jira.example.com`, with its context path if it has one, such as
	 * `https://example.com/jira`. A Cloud site with a custom domain is still reached at its
	 * `atlassian.net` address, as Atlassian's REST API only answers there.
	 */
	readonly url: string
}

/**
 * Connects workflow code to the Jira at `options.url`: what a workflow does there goes through the
 * connection it gives. The URL is config in code, not a setting: the app's build lists it, and a
 * run's host tools reach this site and the others the app connects to, and no other. A site at
 * `<name>.atlassian.net` is Atlassian Cloud, which signs in with an email and API token; any other
 * is Data Center, which signs in with a personal access token. `mesh-flow deploy` and the UI ask
 * for them. Connect once, in a module of the workflow repository's own, and import the connection
 * where a workflow uses it.
 *
 * @param options - The Jira's URL.
 * @returns The connection.
 * @throws When `options.url` isn't an https URL of a site (or http on this machine), and when a
 * Cloud site's URL has a path.
 *
 * @example
 * ```ts
 * // sites/atlassian.mts
 * import { jira } from '@mesh-flow/atlassian'
 *
 * export const companyJira = jira.connect({
 * 	url: 'https://jira.example.com',
 * })
 * ```
 */
export function connect({ url }: JiraConnectOptions): JiraConnection {
	const site = connectorSite(atlassianConnector, atlassianSite('jira', url)).url
	const ownKey = (issue: IssueReference): IssueKey => {
		if (typeof issue === 'string') return issue
		if (issue.site !== undefined && issue.site !== site) throw new Error(otherSite('jira', `The issue ${issue.key}`, issue.site, site))
		return issue.key
	}
	return Object.freeze<JiraConnection>({
		url: site,
		collect: (issue, context) => collect(site, ownKey(issue), context),
		dump: dumpOn(site),
		search: searchOn(site),
		comment: (issue, body, options = {}, context) => comment(site, ownKey(issue), body, options, context),
		transition: (issue, status, context) => transition(site, ownKey(issue), status, context),
	})
}
