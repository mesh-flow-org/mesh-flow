import type { Pushed, ReplyInput } from '@mesh-flow/code-repository'
import { connectorSite, prompt, type Agent, type Check, type Prompt, type Tool, type ToolContext } from '@mesh-flow/core'
import { SiteUrl } from '@mesh-flow/protocol'
import { describe, type DescribeOptions as SiteDescribeOptions } from './merge-request/describe.mts'
import type { MergeRequestContent } from './merge-request/merge-request-text.mts'
import {
	mergedMergeRequest,
	mergeRequest,
	openMergeRequest,
	updateMergeRequest,
	type MergeRequest,
	type UpdatedMergeRequest,
} from './merge-request/merge-request.mts'
import { pipelinePasses, type PipelinePassesOptions } from './merge-request/pipeline-passes.mts'
import { publishedPackages, type PublishedPackagesOptions } from './merge-request/published-packages.mts'
import { reply } from './merge-request/reply.mts'
import { review, type ReviewHandlers, type ReviewOptions, type ReviewOutcome } from './merge-request/review.mts'
import { triage, type PlannedChange, type TriageOptions as SiteTriageOptions } from './merge-request/triage.mts'
import type { ProjectPath } from './project-path.mts'
import { browseOn, type BrowsedRepository, type BrowseInput } from './repository/browse.mts'
import { push } from './repository/push.mts'
import { checkoutOn, type CheckoutInput, type Repository } from './repository/repository.mts'
import { searchCodeOn, type SearchCodeInput } from './repository/search-code.mts'
import { searchOn, type SearchInput, type SearchOutput } from './repository/search.mts'
import { gitlabComUrl, gitlabConnector } from './site.mts'
import type { ReplyOutcome } from './tools/merge-request-tools.mts'
import type { CodeSearchResult } from './tools/search-tools.mts'
import type { PackageType, PublishedPackage } from './tools/pipeline-tools.mts'

/**
 * Names a merge request: its project and its iid, the number after `!`, such as
 * `{ repository: 'team/api', number: 7 }`. One a connection gave also has its `site`, which has to
 * be the connection's.
 */
export interface MergeRequestReference {
	/** The GitLab it is on. Default: the connection's. */
	readonly site?: string
	readonly repository: ProjectPath
	readonly number: number
}

/** What `describe` takes besides the agent and the checkout. */
export interface DescribeOptions extends Omit<SiteDescribeOptions, 'mergeRequest'> {
	/**
	 * The merge request the branch already has, to describe again: the agent starts from its title
	 * and description, for the branch as it was last pushed, and no loop runs when they already
	 * cover that commit. It has to be the merge request of the checkout's branch onto the default branch.
	 */
	readonly mergeRequest?: MergeRequestReference
}

/** What `triage` takes besides the agent and the checkout. */
export interface TriageOptions extends Omit<SiteTriageOptions, 'mergeRequest'> {
	/** The merge request the items are on. */
	readonly mergeRequest: MergeRequestReference
}

/**
 * One GitLab, as workflow code reaches it: `gitlab.connect({ url })` for a GitLab of your own, or
 * `gitlab.public` for gitlab.com. Everything a workflow does on that GitLab goes through it, and
 * a checkout or a merge request it gives remembers its GitLab: handing one to the connection of
 * another GitLab throws. Its host tools only reach this site, with this site's own token.
 *
 * ## In a prompt
 *
 * The connection is a prompt of its own: `${companyGitlab}` in a template renders as "the GitLab at
 * <url>, where `gitlabSearchRepositories` finds projects, `gitlabSearchCode` searches their code and
 * `gitlabBrowse` puts a project's code in the workspace to read", and gives the loop exactly those
 * three tools. They only read, and they need nothing but the words the agent gives them, so every
 * research or planning loop can have them.
 *
 * Nothing else comes with it, and every other tool has to be put in the template on its own:
 *
 * - `push(repository)` and `reply(mergeRequest)` aren't tools yet: each is a function that makes
 *   the tool for one checkout or one merge request, which the workflow has and the agent doesn't.
 *   `${companyGitlab.push(repository)}` lets the agent push that checkout's branch and no other;
 *   `${companyGitlab.reply(mergeRequest)}` lets it reply on that merge request only.
 * - `checkout` makes a branch to work on, which the workflow then pushes and opens a merge request
 *   for. Which branch, and when, is the workflow's to decide, so the agent only gets it when the
 *   template names `${companyGitlab.checkout}`. To let an agent read a project, `browse` is enough.
 * - The functions for code (`describe`, `openMergeRequest`, `review` and the others) and the
 *   `pipelinePasses` check are never an agent's tools: code calls them, or `verify` runs the check.
 *
 * The agent only knows about a checkout the template names: interpolate `${repository}`, which
 * renders as its folder. Two connections can't share one loop, as their tools have the same names.
 *
 * @example Research with the tools for reading
 * ```ts
 * const research = await planner.loop`
 * 	Do preliminary research for ${story} in ${companyGitlab}.
 * 	Write your findings as Markdown in ${Research}, then ${succeed(Research)}.
 * `
 * ```
 *
 * @example Work in a checkout: the connection to read other projects, `push` for this one
 * ```ts
 * const repository = await companyGitlab.checkout({
 * 	repository: 'team/backend/api',
 * 	branch: `feature/${story.key}`,
 * })
 * await developer.loop`
 * 	Implement ${story} in ${repository}. Look up how other projects in ${companyGitlab} do it when that helps.
 * 	Push with ${companyGitlab.push(repository)}, then ${succeed()}.
 * `
 * ```
 *
 * @example Review changes: `push` for the checkout and `reply` for the merge request
 * ```ts
 * await developer.loop`
 * 	Make these changes in ${repository}: ${changes}.
 * 	Push with ${companyGitlab.push(repository)}, then reply to every item with ${companyGitlab.reply(mergeRequest)}.
 * 	When every item is done, ${succeed()}.
 * `
 * ```
 */
export interface GitlabConnection extends Prompt {
	/** The GitLab's URL, such as `https://gitlab.example.com`, without a slash at the end. */
	readonly url: string

	/**
	 * Checks a project out into the workspace, on `branch`, which is made from the default branch when
	 * GitLab doesn't have it yet. The clone comes from the host as a git bundle, so no credential
	 * reaches the sandbox. A checkout of the project that is already there is reused, switched to
	 * `branch` when it is on another; a folder left half-cloned is cloned again, and a folder of the
	 * workflow's own that isn't a checkout is left alone, and the call throws. The checkout goes in a
	 * folder at the GitLab's host and the project's whole path, in lower case, under `repositories/`,
	 * such as `repositories/gitlab.example.com/team/api`, so two GitLabs never share one.
	 *
	 * A tool for agents and a function for code, though usually code's: the workflow picks the branch
	 * it then pushes and opens a merge request for. It isn't among the tools `${companyGitlab}` gives a
	 * loop; an agent gets it only when the template names `${companyGitlab.checkout}`, and one that
	 * only has to read a project needs `browse`. In code, `directory` is where it is on disk. Two
	 * connections' checkout tools can't share one loop, as they have the same name.
	 *
	 * Input: `{ repository, branch }`. `repository` is the project's path with its groups, such as
	 * `team/api`, as `searchRepositories` lists it; `branch` is the branch to work on.
	 *
	 * @throws When GitLab has no such project or the token can't read it, and when the checkout's folder
	 * holds files of the workflow's own that aren't a checkout.
	 *
	 * @example From code
	 * ```ts
	 * const repository = await companyGitlab.checkout({
	 * 	repository: 'team/api',
	 * 	branch: `feature/${story.key.toLowerCase()}`,
	 * })
	 * await writeFile(path.join(repository.directory, 'CHANGELOG.md'), changelog)
	 * await companyGitlab.push(repository)({ message: 'Update the changelog' })
	 * ```
	 *
	 * @example In a prompt
	 * ```ts
	 * const repository = await companyGitlab.checkout({
	 * 	repository: 'team/api',
	 * 	branch: `feature/${story.key.toLowerCase()}`,
	 * })
	 * await developer.loop`Implement ${story} in ${repository}, then push with ${companyGitlab.push(repository)} and ${succeed()}.`
	 * ```
	 */
	readonly checkout: Tool<CheckoutInput, Repository>

	/**
	 * Searches the projects on this GitLab the user of the token is a member of, by words in their
	 * name, path or description: a tool for agents that have to find where a change goes, and a
	 * function for code. Each comes with its path, which `checkout` takes as its `repository`, its
	 * name, description, URL and default branch (none for a project without commits).
	 *
	 * One of the three tools `${companyGitlab}` gives a loop, with `searchCode` and `browse`; it can also be put
	 * in a template on its own.
	 *
	 * Input: `{ query, limit? }`. `query` is the words to look for; `limit` is how many projects come
	 * back, 20 by default and 100 at most. The result is `{ repositories, more }`, with `more` telling
	 * whether more projects match.
	 *
	 * @throws When GitLab turns the token down.
	 *
	 * @example From code
	 * ```ts
	 * const { repositories } = await companyGitlab.searchRepositories({ query: 'billing' })
	 * const branch = `feature/${story.key.toLowerCase()}`
	 * const checkouts = await Promise.all(
	 * 	repositories.map((found) => companyGitlab.checkout({ repository: found.repository, branch })),
	 * )
	 * ```
	 *
	 * @example For an agent
	 * ```ts
	 * await planner.loop`Find the repositories ${story} touches with ${companyGitlab.searchRepositories}, then plan with ${propose(Plan)}.`
	 * ```
	 */
	readonly searchRepositories: Tool<SearchInput, SearchOutput>

	/**
	 * Puts a project's default branch in the workspace, only to read: a tool for agents that have to
	 * see the code of a project `searchRepositories` found before there is a plan, and a function for
	 * code. The clone comes from the host as a git bundle, as a checkout's does. It goes in a folder
	 * apart from the checkouts to work in, under `browsed/`, such as
	 * `browsed/gitlab.example.com/team/api`, so a look never moves a checkout to another branch. A
	 * project browsed before in the run is reused as it is.
	 *
	 * What it gives has no branch to push: `push` and the merge request functions take a checkout from
	 * `checkout`. Two connections' browse tools can't share one loop, as they have the same name.
	 *
	 * One of the three tools `${companyGitlab}` gives a loop, with `searchRepositories` and `searchCode`; it can also be put
	 * in a template on its own.
	 *
	 * Input: `{ repository }`, the project's path with its groups, such as `team/api`, as
	 * `searchRepositories` lists it. The result is where it is, `{ directory, path, defaultBranch }`
	 * among others; in a prompt it renders as `directory`.
	 *
	 * @throws When GitLab has no such project or the token can't read it, and when the folder holds
	 * files of the workflow's own that aren't a checkout.
	 *
	 * @example For an agent
	 * ```ts
	 * await planner.loop`
	 * 	Find the repositories ${story} touches with ${companyGitlab.searchRepositories}.
	 * 	Read the code of each with ${companyGitlab.browse}.
	 * 	Write your findings in ${Research}, then ${succeed(Research)}.
	 * `
	 * ```
	 *
	 * @example From code
	 * ```ts
	 * const contracts = await companyGitlab.browse({ repository: 'team/contracts' })
	 * await planner.loop`Plan ${story} against the contracts in ${contracts}, then ${propose(Plan)}.`
	 * ```
	 */
	readonly browse: Tool<BrowseInput, BrowsedRepository>

	/**
	 * Searches the code on the default branch of this GitLab's projects: a tool for agents that have
	 * to find where something lives, such as which project defines an event, before they `browse` it,
	 * and a function for code. With a `repository` it searches that project, which every GitLab can;
	 * without one it searches every project the token can read, which takes advanced search or exact
	 * code search on the GitLab (Premium and up).
	 *
	 * One of the three tools `${companyGitlab}` gives a loop, with `searchRepositories` and `browse`; it can also be put
	 * in a template on its own.
	 *
	 * Input: `{ query, repository?, limit? }`. `query` is the words to look for, GitLab's filters such
	 * as `filename:*.cs` included; `limit` is how many lines come back, 20 by default and 100 at most.
	 * The result is `{ searched: true, matches, more }`, each match with its `repository`, `path`,
	 * `startLine` and `text`, or `{ searched: false, reason }` when GitLab didn't search: a project it
	 * doesn't have, or a search across projects it can't do. That is a result, so the agent can search
	 * one project instead, rather than a throw that fails its loop.
	 *
	 * @throws When GitLab turns the token down.
	 *
	 * @example For an agent
	 * ```ts
	 * await planner.loop`
	 * 	Find where ${story} touches the code with ${companyGitlab.searchCode}.
	 * 	Read the projects it finds with ${companyGitlab.browse}.
	 * 	Write your findings in ${Research}, then ${succeed(Research)}.
	 * `
	 * ```
	 *
	 * @example From code
	 * ```ts
	 * const found = await companyGitlab.searchCode({
	 * 	query: 'OrderPlaced',
	 * 	repository: 'team/contracts',
	 * })
	 * const files = found.searched ? found.matches.map((match) => match.path) : []
	 * ```
	 */
	readonly searchCode: Tool<SearchCodeInput, CodeSearchResult>

	/**
	 * The tool that commits every change in the checkout and pushes the branch, for an agent to call
	 * when its work is ready, and for code that changed files itself. It isn't among the tools
	 * `${companyGitlab}` gives a loop: put `${companyGitlab.push(repository)}` in the template, so the
	 * agent can push that checkout and no other. The commits go to the host as a
	 * git bundle of what GitLab doesn't have yet (on top of the default branch for a new branch), and
	 * the host pushes them with the token. A checkout without changes since the last push pushes
	 * nothing, so calling it again is safe.
	 *
	 * @param repository - The checkout to push, from `checkout`.
	 * @returns The tool. Its input is `{ message }`, the commit message; it resolves to `{ pushed, head }`:
	 * whether anything went up, and the branch's commit on GitLab.
	 * @throws When the checkout is of another GitLab. From the tool: when a new branch has no commits on
	 * top of the default branch, as there is nothing to push, and when GitLab turns the push down, such
	 * as for a protected branch.
	 *
	 * @example From code
	 * ```ts
	 * await writeFile(path.join(repository.directory, 'global.json'), globalJson)
	 * const { head } = await companyGitlab.push(repository)({ message: 'Pin the .NET SDK' })
	 * ```
	 *
	 * @example For an agent
	 * ```ts
	 * await developer.loop`Fix the pipeline in ${repository}. Push with ${companyGitlab.push(repository)}, then ${succeed()}.`
	 * ```
	 */
	readonly push: (repository: Repository) => Tool<{ message: string }, Pushed>

	/**
	 * Has `agent` write the title and description of the merge request for a checkout's branch, in one
	 * loop. Code reads what the agent needs first: the branch's commits and diff against the default
	 * branch, the project's merge request templates (`.gitlab/merge_request_templates/`), and its
	 * settings that lint commit messages or titles, commitlint's or a CI job's; the agent fills a
	 * template in, or a default shape when there is none, and keeps to those settings. The description
	 * says what the branch changes and why, as it is now: never what happened on the way there. The
	 * package ships no agent: the workflow passes its own. Without `mergeRequest`, what is described is
	 * what is committed, at the checkout's `HEAD`; a branch without commits of its own is refused. When
	 * the branch has an open merge request all the same, the agent starts from its text, and no loop
	 * runs when that text already covers `HEAD`.
	 *
	 * With `mergeRequest`, it describes that merge request again, for after a round of review: the
	 * agent rewrites the current text for the branch as it was last pushed. When the text already
	 * covers that commit, or the merge request is closed, no loop runs and the current text comes back.
	 * A merge request of another branch, or onto another branch than the default one, is refused.
	 *
	 * Writing the text is up to the caller: the result goes to `openMergeRequest` or
	 * `updateMergeRequest` as it is. It stops with the run, as the loop does.
	 *
	 * @param agent - The agent that writes the text: the workflow's own, as the package ships none.
	 * @param repository - The checkout whose branch to describe, from `checkout`.
	 * @param options - The issue it closes, the merge request to describe again, and the loop's limit.
	 * @returns The title and description, the commit they describe, and what they close, ready for
	 * `openMergeRequest` or `updateMergeRequest`.
	 * @throws When the checkout or the merge request is of another GitLab, when the branch has no
	 * commits of its own, when `mergeRequest` is of another branch or onto another branch than the
	 * default one, and when the loop fails or runs out of its limit.
	 *
	 * @example A new merge request
	 * ```ts
	 * const text = await companyGitlab.describe(writer, repository, { issue: story })
	 * const mergeRequest = await companyGitlab.openMergeRequest(repository, text)
	 * ```
	 *
	 * @example After a round of review
	 * ```ts
	 * const text = await companyGitlab.describe(writer, repository, { issue: story, mergeRequest })
	 * await companyGitlab.updateMergeRequest(mergeRequest, text)
	 * ```
	 *
	 * @example Reading the text before opening it
	 * ```ts
	 * const content = await companyGitlab.describe(writer, repository, { issue: story })
	 * // A rerun describes the open merge request again, with the key in its title already.
	 * const prefix = `${story.key}: `
	 * const title = content.title.includes(prefix) ? content.title : `${prefix}${content.title}`
	 * const mergeRequest = await companyGitlab.openMergeRequest(repository, { ...content, title })
	 * ```
	 */
	readonly describe: (agent: Agent, repository: Repository, options?: DescribeOptions) => Promise<MergeRequestContent>

	/**
	 * Commits and pushes what the checkout holds, then opens a merge request for its branch onto the
	 * default branch. When the branch already has an open merge request, that one gets the title and
	 * the description instead, so a rerun opens nothing twice. An open merge request whose description
	 * was written for the same commit keeps it, as it was reviewed. The description is signed like
	 * every post, and marked with the commit it describes, which `describe` reads to skip its loop.
	 *
	 * When the text was written from a merge request (`basedOn`), that one is updated with
	 * `updateMergeRequest`, never a new one opened: it may have been merged or closed meanwhile, and
	 * someone may have edited it, which the person is asked about first.
	 *
	 * The content usually comes from `describe`, but code can write it too: `title` and `description`
	 * are all it needs, and `closes` puts `Fixes <key>` in the footer. Text without `basedOn` replaces
	 * what an open merge request of the branch has, also an edit a person made.
	 *
	 * @param repository - The checkout whose branch to open the merge request for, from `checkout`.
	 * @param content - The title and description, and optionally the issue it closes.
	 * @param context - Leave it out in workflow code, where the run's signal stops the call. Pass the
	 * context a tool's action got when you call this from a tool of your own.
	 * @returns The merge request, which renders as its URL in a prompt.
	 * @throws When the checkout is of another GitLab; when the branch has no commits on top of the
	 * default branch; when the branch already has an open merge request onto another target branch,
	 * such as after a reviewer changed its target; and when GitLab turns the push or the merge request
	 * down.
	 *
	 * @example With a description an agent wrote
	 * ```ts
	 * const text = await companyGitlab.describe(writer, repository, { issue: story })
	 * const mergeRequest = await companyGitlab.openMergeRequest(repository, text)
	 * ```
	 *
	 * @example With a description of your own
	 * ```ts
	 * const mergeRequest = await companyGitlab.openMergeRequest(repository, {
	 * 	title: `Update packages for ${story.key}`,
	 * 	description: 'Updates every NuGet package to its latest minor version.',
	 * 	closes: story,
	 * })
	 * await jira.comment(story, `Opened ${mergeRequest.url}`, { key: `mr-${repository.name}` })
	 * ```
	 */
	readonly openMergeRequest: (repository: Repository, content: MergeRequestContent, context?: ToolContext) => Promise<MergeRequest>

	/**
	 * Gives a merge request a new title and description, such as `describe` wrote them after a round of
	 * review. Nothing is written when the merge request already says this, or when it's closed: a
	 * merged merge request keeps the text it was reviewed with. When someone edited it after `describe`
	 * read it, the person is asked whether to overwrite the edit, and nothing is written when they say
	 * no. Pushes nothing: push first when the text describes new commits.
	 *
	 * @param reference - The merge request: anything with its `repository` and `number`, such as one
	 * `openMergeRequest` gave.
	 * @param content - The new title and description, and optionally the issue it closes. Text written
	 * from another merge request than `reference` is refused.
	 * @param context - Leave it out in workflow code, where the run's signal stops the call. Pass the
	 * context a tool's action got when you call this from a tool of your own.
	 * @returns The merge request as it is then, with `skipped` saying why when nothing was written:
	 * `unchanged` when it already said this, `closed` when it's closed, and `edited` when the person kept
	 * someone's edit.
	 * @throws When the merge request is of another GitLab, when `content` was written from another
	 * merge request, and when GitLab has no such merge request.
	 *
	 * @example After a round of review
	 * ```ts
	 * const text = await companyGitlab.describe(writer, repository, { issue: story, mergeRequest })
	 * await companyGitlab.updateMergeRequest(mergeRequest, text)
	 * ```
	 *
	 * @example A title of your own
	 * ```ts
	 * const updated = await companyGitlab.updateMergeRequest(
	 * 	{ repository: 'team/api', number: 7 },
	 * 	{ title: 'Draft: Update packages', description },
	 * )
	 * if (updated.skipped === 'closed') return
	 * ```
	 */
	readonly updateMergeRequest: (
		reference: MergeRequestReference,
		content: MergeRequestContent,
		context?: ToolContext,
	) => Promise<UpdatedMergeRequest>

	/**
	 * Reads a merge request as it is now: its title, description, state, whether it was merged and
	 * with which commit, and its head commit and branch.
	 *
	 * @param reference - The merge request: anything with its `repository` and `number`.
	 * @param context - Leave it out in workflow code, where the run's signal stops the call. Pass the
	 * context a tool's action got when you call this from a tool of your own.
	 * @returns The merge request, which renders as its URL in a prompt.
	 * @throws When the merge request is of another GitLab, and when GitLab has no such merge request,
	 * or the token can't read it.
	 *
	 * @example
	 * ```ts
	 * const current = await companyGitlab.mergeRequest({ repository: 'team/api', number: 7 })
	 * if (current.merged) await jira.transition(story, 'Done')
	 * ```
	 */
	readonly mergeRequest: (reference: MergeRequestReference, context?: ToolContext) => Promise<MergeRequest>

	/**
	 * The merge request this run opened that merged the checkout's branch into the default branch, when
	 * there is one; the latest, when there are several. A run that starts over after a repository was
	 * delivered, such as one whose sandbox was lost, finds it here, while the branch may be gone or hold
	 * nothing new. A merge of the branch by an earlier run or by a person isn't this run's, and isn't
	 * found.
	 *
	 * @param repository - The checkout whose branch to look for, from `checkout`.
	 * @param context - Leave it out in workflow code, where the run's signal stops the call. Pass the
	 * context a tool's action got when you call this from a tool of your own.
	 * @returns The merge request, or `undefined` when no merge request this run opened for the branch
	 * was merged.
	 * @throws When the checkout is of another GitLab, and when GitLab has no such project, or the token
	 * can't read it.
	 *
	 * @example Deliver each repository once, also across a rerun
	 * ```ts
	 * const mergeRequest = (await companyGitlab.mergedMergeRequest(repository)) ?? (await deliver(repository))
	 * ```
	 */
	readonly mergedMergeRequest: (repository: Repository, context?: ToolContext) => Promise<MergeRequest | undefined>

	/**
	 * Watches a merge request until it's merged or closed, and calls the handlers as things happen on
	 * it: comments come in one list per look, so a reviewer's round is one call, and a failed pipeline
	 * comes once per commit, once it has completed. An item handed to the handler gets 👀 on GitLab
	 * first, and a "👀 Reading..." reply in its thread that the first answer to it replaces, taking the
	 * 👀 off again. Handlers run one at a time. The wait between looks is on the engine's clock, where
	 * the run can be paused. A look that fails is tried again on the next one, for up to
	 * `toleratedOutage`, so a watch that takes days outlives a dropped connection.
	 *
	 * @param on - The merge request to watch: anything with its `repository` and `number`.
	 * @param handlers - What to do with new comments and with a failed pipeline. A handler left out
	 * lets those pass by.
	 * @param options - How often to look, and how long GitLab may keep failing to answer.
	 * @param context - Leave it out in workflow code, where the run's signal stops the call. Pass the
	 * context a tool's action got when you call this from a tool of your own. It stops the calls to
	 * GitLab; the waits between looks stop with the run.
	 * @returns Whether the merge request was merged or closed, and the merge request as it was then.
	 * @throws When the merge request is of another GitLab, when GitLab keeps failing for longer than
	 * `toleratedOutage`, or turns the token down, and when a handler throws.
	 *
	 * @example Wait for a merge without handling anything
	 * ```ts
	 * const { state } = await companyGitlab.review(mergeRequest, {})
	 * if (state === 'merged') await jira.transition(story, 'Done')
	 * ```
	 *
	 * @example Handle review and pipeline failures with agents
	 * ```ts
	 * await companyGitlab.review(mergeRequest, {
	 * 	pipelineFailed: ({ failures }) => developer.loop`
	 * 		The pipeline of ${mergeRequest} failed: ${failures}. Fix it in ${repository}, push with ${companyGitlab.push(repository)},
	 * 		and hand in with ${verify(companyGitlab.pipelinePasses(mergeRequest, { checkout: repository }))}.
	 * 	`,
	 * 	comments: async (comments) => {
	 * 		const changes = await companyGitlab.triage(developer, repository, { mergeRequest, comments })
	 * 		for (const change of changes)
	 * 			await developer.loop`
	 * 				Make ${change.plan} in ${repository}, push with ${companyGitlab.push(repository)},
	 * 				and reply to ${change.item.id} with ${companyGitlab.reply(mergeRequest)}.
	 * 			`
	 * 	},
	 * })
	 * ```
	 */
	readonly review: (
		on: MergeRequestReference,
		handlers: ReviewHandlers,
		options?: ReviewOptions,
		context?: ToolContext,
	) => Promise<ReviewOutcome>

	/**
	 * Has `agent` sort review items into questions and requests for a change, in one loop that changes
	 * nothing. A question, and a change the agent won't make, get the answer as the reply, in place of
	 * the "👀 Reading..." reply. A request for a change gets a plan as the reply, what the agent will do
	 * about it, and comes back to the caller, which has the work done in a loop of its own and has its
	 * answer say what was done, with `reply`.
	 *
	 * Code posts the replies, not the agent, once the loop is done. A note deleted since it was read is
	 * left out. Stopping the run stops the loop and any reply still in flight.
	 *
	 * @param agent - The agent that sorts the items: the workflow's own, as the package ships none.
	 * @param repository - The checkout of the merge request's branch, which the agent reads to answer.
	 * @param options - The merge request, the items `review` handed over, and the loop's limit.
	 * @returns The items that ask for a change, each with the agent's plan for it. Empty when every
	 * item was a question or a change the agent won't make, which got its answer already.
	 * @throws When the checkout or the merge request is of another GitLab; when the loop fails or runs
	 * out of its limit; and, with the stop's reason, when the run stops.
	 *
	 * @example In a review
	 * ```ts
	 * await companyGitlab.review(mergeRequest, {
	 * 	comments: async (comments) => {
	 * 		const changes = await companyGitlab.triage(developer, repository, { mergeRequest, comments })
	 * 		for (const change of changes)
	 * 			await developer.loop`
	 * 				Make ${change.plan} in ${repository}, push with ${companyGitlab.push(repository)},
	 * 				and reply to ${change.item.id} with ${companyGitlab.reply(mergeRequest)}.
	 * 			`
	 * 	},
	 * })
	 * ```
	 */
	readonly triage: (agent: Agent, repository: Repository, options: TriageOptions) => Promise<readonly PlannedChange[]>

	/**
	 * The tool that replies to a review item on a merge request, in the item's thread, for an agent
	 * that made a change a reviewer asked for, and for code. The item is named by the id `review`
	 * handed over, such as `note/12`. It isn't among the tools `${companyGitlab}` gives a loop: put
	 * `${companyGitlab.reply(mergeRequest)}` in the template, so the agent replies on that merge
	 * request only.
	 *
	 * With `stage: 'plan'` the reply says what will be done, in place of the "👀 Reading..." reply. The
	 * answer that follows, what was done, is then a reply of its own, so the reviewer is notified of it.
	 * A question needs no plan: its answer replaces the reading reply right away. Every reply is signed
	 * like every post.
	 *
	 * @param on - The merge request the items are on: anything with its `repository` and `number`.
	 * @returns The tool. Its input is `{ item, text, stage? }`: the item's id, the reply in Markdown,
	 * and `plan` or `answer` (the default). It resolves to the posted reply, or to `{ gone: true }` when
	 * the note was deleted since it was read.
	 * @throws When the merge request is of another GitLab.
	 *
	 * @example From code
	 * ```ts
	 * await companyGitlab.reply(mergeRequest)({ item: comment.id, text: 'Renamed in the next push.' })
	 * ```
	 *
	 * @example For an agent
	 * ```ts
	 * for (const change of changes)
	 * 	await developer.loop`
	 * 		Make ${change.plan} in ${repository}, push with ${companyGitlab.push(repository)},
	 * 		and reply to ${change.item.id} with ${companyGitlab.reply(mergeRequest)}.
	 * 	`
	 * ```
	 */
	readonly reply: (on: MergeRequestReference) => Tool<ReplyInput, ReplyOutcome>

	/**
	 * A check for `verify`: waits for the pipeline of the merge request's head commit to complete, and
	 * reports each job that failed as a finding, with GitLab's reason and a link to its log. A pipeline
	 * takes a while to appear after a push, so a commit without one is looked at again until
	 * `appearWithin` has passed; a project without CI then passes. A look that fails is tried again on
	 * the next one, for up to `toleratedOutage`. The waits are on the engine's clock, where the run can
	 * be paused.
	 *
	 * @param on - The merge request: anything with its `repository` and `number`.
	 * @param options - How often to look, how long to wait for a pipeline to appear and for GitLab to
	 * answer again, and the checkout whose last push to look at.
	 * @returns The check, for `verify` in an agent's template, or for `runCheck` in code. No findings
	 * means the pipeline passed, or that no pipeline appeared within `appearWithin`.
	 * @throws When the merge request or the checkout is of another GitLab. From the check: when looks at
	 * GitLab kept failing for longer than `toleratedOutage`, or GitLab turns the token down; and, with
	 * the stop's reason, when the run stops.
	 *
	 * @example From code
	 * ```ts
	 * const pipeline = companyGitlab.pipelinePasses(mergeRequest, { checkout: repository })
	 * const findings = await runCheck(pipeline, { abortSignal })
	 * const list = findings.map((finding) => `- ${finding.message}`).join('\n')
	 * if (findings.length > 0) await jira.comment(story, `The pipeline failed:\n\n${list}`)
	 * ```
	 *
	 * @example For an agent
	 * ```ts
	 * await developer.loop`
	 * 	Fix the build, push with ${companyGitlab.push(repository)}
	 * 	and hand in with ${verify(companyGitlab.pipelinePasses(mergeRequest, { checkout: repository }))}.
	 * `
	 * ```
	 */
	readonly pipelinePasses: (on: MergeRequestReference, options?: PipelinePassesOptions) => Check

	/**
	 * The packages of `type` that the merge of a merge request published: it waits for the pipeline of
	 * the commit the merge left on the target branch to complete, then lists the packages in the
	 * project's package registry that pipeline built. A merge request that isn't merged, a pipeline
	 * that failed or waits for a person to start a job, or no pipeline within `appearWithin`, fails
	 * the call: the packages a dependent project would take don't exist, or may not yet. GitLab reads a
	 * NuGet package's name and version after the upload, in the background, so it also waits, for up
	 * to `processWithin`, until every package of that pipeline is processed. A look that fails is tried
	 * again on the next one, for up to `toleratedOutage`.
	 *
	 * @param on - The merged merge request: anything with its `repository` and `number`.
	 * @param type - The kind of package: `nuget`, `npm`, `maven`, `pypi` or `generic`.
	 * @param options - How often to look, and how long to wait for the pipeline, the processing and
	 * GitLab to answer again.
	 * @param context - Leave it out in workflow code, where the run's signal stops the call. Pass the
	 * context a tool's action got when you call this from a tool of your own. It stops the calls to
	 * GitLab; the waits between looks stop with the run.
	 * @returns Each package's name and version; none when the pipeline published no package of `type`.
	 * @throws When the merge request is of another GitLab; when it isn't merged; when the pipeline of the
	 * merge failed, waits for a person, or didn't appear within `appearWithin`; when GitLab couldn't
	 * process a package of the pipeline, or still processes one after `processWithin`; and when looks
	 * at GitLab kept failing for longer than `toleratedOutage`.
	 *
	 * @example Hand a library's new version to the projects that use it
	 * ```ts
	 * const { state } = await companyGitlab.review(libraryMergeRequest, handlers)
	 * if (state === 'closed') throw new Error(`${libraryMergeRequest.url} was closed without a merge.`)
	 * const packages = await companyGitlab.publishedPackages(libraryMergeRequest, 'nuget')
	 * if (packages.length === 0) return
	 * await dotnet.updatePackages(consumer, packages)
	 * const versions = packages.map((published) => `${published.name} ${published.version}`).join(', ')
	 * await companyGitlab.push(consumer)({ message: `Update to ${versions}` })
	 * ```
	 */
	readonly publishedPackages: (
		on: MergeRequestReference,
		type: PackageType,
		options?: PublishedPackagesOptions,
		context?: ToolContext,
	) => Promise<readonly PublishedPackage[]>
}

/** Which GitLab {@link connect} reaches, and how. */
export interface ConnectOptions {
	/**
	 * Where the GitLab is, such as `https://gitlab.example.com`, or with a path when it lives under
	 * one, such as `https://example.com/gitlab`.
	 */
	readonly url: string
	/**
	 * The application ID of an OAuth application on the GitLab, which the user signs in with, as
	 * the device flow does: GitLab 17.3 or later, the application not confidential, with the `api`
	 * scope and the device authorization grant. An application ID isn't a secret, so it may live in
	 * git. Without it, the GitLab takes a token, set per GitLab, instead.
	 */
	readonly clientId?: string
}

/**
 * Connects workflow code to the GitLab at `options.url`, such as a GitLab of your own: what a
 * workflow does there goes through the connection it gives. The URL is config in code, not a
 * setting: the app's build lists it, and a run's host tools reach this GitLab and the others the
 * app connects to, and no other. With a `clientId`, the user signs in to it: a run that needs it
 * and finds no session waits for the sign-in, and the UI says where to sign in, as for AWS.
 * Without one, `mesh-flow deploy` and the UI ask for its token. Connect once, in a module of the
 * workflow repository's own, and import the connection where it's used. Connecting twice to one
 * GitLab gives connections to the same site.
 *
 * @param options - `url`: where the GitLab is; `clientId`: the OAuth application to sign in with.
 * @returns The connection.
 * @throws When `options.url` isn't an http(s) URL of a site, such as one with a password or a query
 * in it, when another connection to it names another client ID, or for gitlab.com: use
 * `gitlab.public`.
 *
 * @example
 * ```ts
 * // repositories/gitlab-hosts.mts
 * import { gitlab } from '@mesh-flow/gitlab'
 *
 * export const companyGitlab = gitlab.connect({
 * 	url: 'https://gitlab.example.com',
 * 	clientId: '2b1c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6',
 * })
 * ```
 *
 * ```ts
 * // workflows/develop.mts
 * const repository = await companyGitlab.checkout({
 * 	repository: 'team/api',
 * 	branch: `feature/${story.key.toLowerCase()}`,
 * })
 * ```
 */
export function connect({ url, clientId }: ConnectOptions): GitlabConnection {
	if (SiteUrl.parse(url) === gitlabComUrl) throw new Error(`Use gitlab.public for ${gitlabComUrl}, not gitlab.connect.`)
	return connectionTo(connectorSite(gitlabConnector, url, clientId === undefined ? {} : { clientId }).url)
}

/** The connection to `site`, a GitLab's URL as `connectorSite` gave it back. */
function connectionTo(site: string): GitlabConnection {
	const checkout = checkoutOn(site)
	const searchRepositories = searchOn(site)
	const browse = browseOn(site)
	const searchCode = searchCodeOn(site)
	const ownRepository = (repository: Repository): Repository => {
		if (repository.site !== site) throw new Error(otherSite(`The checkout ${repository.path}`, repository.site, site))
		return repository
	}
	const ownMergeRequest = (reference: MergeRequestReference) => {
		if (reference.site !== undefined && reference.site !== site)
			throw new Error(otherSite(`The merge request ${reference.repository}!${String(reference.number)}`, reference.site, site))
		return { site, repository: reference.repository, number: reference.number }
	}
	const readingTools = prompt`the GitLab at ${site}, where ${searchRepositories} finds projects, ${searchCode} searches their code and ${browse} puts a project's code in the workspace to read`
	return Object.freeze<GitlabConnection>({
		...readingTools,
		url: site,
		checkout,
		searchRepositories,
		browse,
		searchCode,
		push: (repository) => push(ownRepository(repository)),
		describe: (agent, repository, options = {}) => {
			const { mergeRequest: describedAgain, ...describeOptions } = options
			return describe(agent, ownRepository(repository), {
				...describeOptions,
				...(describedAgain === undefined ? {} : { mergeRequest: ownMergeRequest(describedAgain) }),
			})
		},
		openMergeRequest: (repository, content, context) => openMergeRequest(ownRepository(repository), content, context),
		updateMergeRequest: (reference, content, context) => updateMergeRequest(ownMergeRequest(reference), content, context),
		mergeRequest: (reference, context) => mergeRequest(ownMergeRequest(reference), context),
		mergedMergeRequest: (repository, context) => mergedMergeRequest(ownRepository(repository), context),
		review: (on, handlers, options, context) => review(ownMergeRequest(on), handlers, options, context),
		triage: (agent, repository, options) =>
			triage(agent, ownRepository(repository), { ...options, mergeRequest: ownMergeRequest(options.mergeRequest) }),
		reply: (on) => reply(ownMergeRequest(on)),
		pipelinePasses: (on, options = {}) =>
			pipelinePasses(ownMergeRequest(on), {
				...options,
				...(options.checkout === undefined ? {} : { checkout: ownRepository(options.checkout) }),
			}),
		publishedPackages: (on, type, options, context) => publishedPackages(ownMergeRequest(on), type, options, context),
	})
}

/** Says that `what` is on the GitLab at `itsSite`, not on this connection's. */
function otherSite(what: string, itsSite: string, site: string): string {
	return `${what} is on the GitLab at ${itsSite}, not on ${site}: use the connection it came from.`
}

/**
 * The connection to gitlab.com: `gitlab.public`, for a workflow on gitlab.com that has no URL to
 * write down. Its runs reach gitlab.com whether the app declares it or not, as it's the GitLab
 * everyone has. They sign in with mesh-flow's own OAuth application there, when a run first needs
 * gitlab.com, or up front with `mesh-flow login gitlab https://gitlab.com`. It's the only way to
 * gitlab.com: `gitlab.connect` refuses it.
 *
 * @example
 * ```ts
 * import { gitlab } from '@mesh-flow/gitlab'
 *
 * const repository = await gitlab.public.checkout({
 * 	repository: 'team/api',
 * 	branch: `feature/${story.key.toLowerCase()}`,
 * })
 * ```
 */
export const publicGitlab: GitlabConnection = connectionTo(gitlabComUrl)
