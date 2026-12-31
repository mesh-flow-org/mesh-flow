# `@mesh-flow/gitlab`

The GitLab connector for mesh-flow. A connector gives workflows one outside system; this one gives them GitLab, on gitlab.com and on GitLabs of your own, several in one workflow if need be: functions for code, tools for agents, a check for `verify`, and GitLab's webhooks for triggers. Whatever needs a token, API calls and git fetches and pushes, runs on the host through the gateway; the sandbox never has one, and needs no network for git at all.

## Install

```bash
pnpm add @mesh-flow/gitlab@alpha
```

The packages are on the `alpha` dist-tag until the first stable release. Update all `@mesh-flow/*`
packages together while on alpha: alphas may break each other. Setting up an app is in
[`@mesh-flow/engine`](../engine/README.md#install-it-in-your-app).

It shares its checkouts, `describe`, `review`, `triage` and `reply` with the other code host connectors through `@mesh-flow/code-repository`, so a workflow reads the same on each.

## Setup

A GitLab's URL is config, in the workflow repository's code: connect to it once, in a module of your own, and import the connection where a workflow uses it. `gitlab.public` is gitlab.com, without a URL to write down.

```ts
// repositories/gitlab-hosts.mts
import { gitlab } from '@mesh-flow/gitlab'

export const companyGitlab = gitlab.connect({
	url: 'https://gitlab.example.com',
	clientId: '2b1c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6',
})
```

Install the package where `mesh-flow serve` runs and add it as a connector:

```sh
pnpm add @mesh-flow/gitlab
mesh-flow connector add @mesh-flow/gitlab
```

### Signing in

With a `clientId`, you sign in to the GitLab, as with GitLab's own CLI: a run that needs it and finds no session waits for the sign-in, and the UI and `mesh-flow show <run>` say where to approve it and with which code. Signing in up front works too:

```sh
mesh-flow login gitlab https://gitlab.example.com
```

The client ID is the application ID of an OAuth application on that GitLab, which an admin registers once for the team, or you register under your own profile: not confidential, with the `api` scope and the device authorization grant. The device sign-in needs GitLab 17.3 or later. An application ID isn't a secret, so it lives in git with the URL. The session goes to the credential store under `gitlab/<host>/session`, and is renewed with its refresh token before it runs out; once GitLab ends it, the next run that needs it waits for a sign-in again.

`gitlab.public` signs in with mesh-flow's own OAuth application on gitlab.com, once a run first needs it. To sign in up front, run `mesh-flow login gitlab https://gitlab.com`. `gitlab.public` is the only way to gitlab.com: `gitlab.connect` refuses it.

### Tokens

Without a `clientId`, set a token for the GitLab instead: a personal, group or project access token with the `api` scope. `mesh-flow deploy` and the UI's settings name the ones still missing. `gitlab.public` signs in, so it needs no token.

```sh
mesh-flow credential set gitlab/gitlab.example.com/token < token.txt
```

Each GitLab's token or session is a credential of its own, named after its host and path, so it only ever goes to the GitLab it was set for. A run reaches the GitLabs its app connects to with `gitlab.connect` in a module, so at load time rather than inside a workflow, and gitlab.com; a call for any other GitLab is refused before anything is sent. The sandbox image needs `git` next to `node`.

## Usage

The agents are the workflow repository's own; the package takes them as parameters. A merge request often closes a Jira issue, such as one `@mesh-flow/atlassian` collected:

```ts
// workflows/develop.mts
import { JiraIssueParameters } from '@mesh-flow/atlassian'
import { succeed, verify, workflow, type Agent } from '@mesh-flow/core'
import { companyGitlab } from '../repositories/gitlab-hosts.mts'
import { companyAtlassian } from '../sites/atlassian/hosts.mts'

// The workflow repository's own agents: packages ship none.
declare const developer: Agent
declare const writer: Agent

export const develop = workflow('develop', JiraIssueParameters, async ({ parameters }) => {
	const story = await companyAtlassian.jira.collect(parameters.key)
	const repository = await companyGitlab.checkout({
		repository: 'team/backend/api',
		branch: `feature/${story.key}`,
	})

	await developer.loop`Implement ${story} in ${repository}. Push with ${companyGitlab.push(repository)}, then ${succeed()}.`

	const text = await companyGitlab.describe(writer, repository, { issue: story })
	const mergeRequest = await companyGitlab.openMergeRequest(repository, text)

	await companyGitlab.review(mergeRequest, {
		pipelineFailed: ({ failures }) => developer.loop`
			The pipeline of ${mergeRequest} failed: ${failures}. Fix it in ${repository}, push with ${companyGitlab.push(repository)},
			and hand in with ${verify(companyGitlab.pipelinePasses(mergeRequest, { checkout: repository }))}.
		`,
		async comments(comments) {
			const changes = await companyGitlab.triage(developer, repository, { mergeRequest, comments })
			if (changes.length === 0) return
			await developer.loop`
				Make these changes in ${repository}, as you planned them: ${changes}. Push with ${companyGitlab.push(repository)},
				then reply to every item with what you did, using ${companyGitlab.reply(mergeRequest)}. When every item is done, ${succeed()}.
			`
			const revisedText = await companyGitlab.describe(writer, repository, { issue: story, mergeRequest })
			await companyGitlab.updateMergeRequest(mergeRequest, revisedText)
		},
	})

	return { packages: await companyGitlab.publishedPackages(mergeRequest, 'nuget') }
})
```

Each function below is one of a connection's, written here as `gitlab.public` or `companyGitlab`. A checkout or a merge request remembers the GitLab it came from, and the connection of another GitLab refuses it, so two GitLabs in one workflow never mix.

### Repositories

`companyGitlab.searchRepositories` is a tool for an agent that has to find where a change goes: it searches the projects the token's user is a member of by words in their name, path or description, and lists each with the path `checkout` takes.

`companyGitlab.checkout({ repository, branch })` puts a checkout of the project in the workspace, on the branch, made from the default branch when GitLab doesn't have it yet. Its folder is `repositories/<host>/<project path>` in lower case, such as `repositories/gitlab.example.com/team/backend/api`, so `team/backend/api` and `team/frontend/api` never share one, and neither do two GitLabs' projects of one path. A project is named by its whole path, groups and subgroups too: `team/backend/api`. `companyGitlab.push(repository)` is the tool that commits and pushes. Both go through the host as git bundles: the host fetches and pushes with the token, and the sandbox only gets the commits.

An agent only knows about a checkout that its template names: put `${repository}` in the prompt, which renders as the checkout's folder. An agent that has to read projects it found itself gets `companyGitlab.browse`, a tool that puts a project's default branch in the workspace to read, under `browsed/<host>/<project path>`, apart from the checkouts to work in. What it gives has no branch to push. It can go in a template on its own, for a loop that reads projects the workflow names:

```ts
const contracts = await companyGitlab.browse({ repository: 'team/contracts' })

await planner.loop`
	Plan ${story} against the contracts in ${contracts}.
	When a contract refers to another project, read it with ${companyGitlab.browse}.
	Write the plan to ${planFile}, then propose it with ${propose(Plan)}.
`
```

### Agents and the connection

The connection is a prompt of its own. `${companyGitlab}` in a template renders as "the GitLab at <url>, where `gitlabSearchRepositories` finds projects, `gitlabSearchCode` searches their code and `gitlabBrowse` puts a project's code in the workspace to read", and gives the loop exactly those three tools. They only read, and need nothing but the words the agent gives them, so any research or planning loop can have them:

```ts
const research = await planner.loop`
	Do preliminary research for ${story} in ${companyGitlab}.
	Write your findings as Markdown in ${Research}, then ${succeed(Research)}.
`
```

Nothing else comes with `${companyGitlab}`. Every other tool goes in the template on its own, and the table says why:

| Tool | In `${companyGitlab}` | How an agent gets it |
| --- | --- | --- |
| `searchRepositories`, `searchCode`, `browse` | Yes | `${companyGitlab}`, or each on its own, such as `${companyGitlab.browse}` |
| `push(repository)` | No: it's a function that makes the tool for one checkout, which the workflow has | `${companyGitlab.push(repository)}`: the agent can push that checkout's branch and no other |
| `reply(mergeRequest)` | No: it's a function that makes the tool for one merge request | `${companyGitlab.reply(mergeRequest)}`: the agent replies on that merge request only |
| `checkout` | No: it makes a branch to work on, which is the workflow's to pick | `${companyGitlab.checkout}`, when the agent really has to pick; to read a project, `browse` is enough |
| `describe`, `openMergeRequest`, `review`, `triage` and the other functions | No: code calls them | Never; `pipelinePasses` is a check for `verify` |

So a loop that works in a checkout names the connection for reading, and `push` and `reply` for what it changes:

```ts
const repository = await companyGitlab.checkout({
	repository: 'team/backend/api',
	branch: `feature/${story.key}`,
})

await developer.loop`
	Implement ${story} in ${repository}. Look up how other projects in ${companyGitlab} do it when that helps.
	Push with ${companyGitlab.push(repository)}, then ${succeed()}.
`

await developer.loop`
	Make these changes in ${repository}: ${changes}.
	Push with ${companyGitlab.push(repository)}, then reply to every item with ${companyGitlab.reply(mergeRequest)}.
	When every item is done, ${succeed()}.
`
```

Two connections can't share one loop, as their tools have the same names. In an agent's `system`, the connection gives every loop of that agent the tools for reading.

`companyGitlab.searchCode` searches the code on the default branch: of one project, on every GitLab, or of every project the token can read, on a GitLab with advanced search or exact code search (Premium and up). When GitLab can't search as asked, the result says why (`{ searched: false, reason }`), so the agent searches one project instead of failing its loop.

### Merge requests

`companyGitlab.describe(agent, repository, { issue, mergeRequest, limit })` has the agent write the title and description, from the branch's commits and diff, the project's merge request templates (the Markdown files in `.gitlab/merge_request_templates/`), and its settings that lint commit messages or titles: commitlint's, or a job in `.gitlab-ci.yml` or `.gitlab/ci/*.yml` that runs commitlint or a title check. The title is at most 255 characters. `issue` is the issue the merge request closes, by its `key`: `Fixes PROJ-7` goes in the footer, which GitLab's Jira integration acts on.

`companyGitlab.openMergeRequest(repository, text)` opens the merge request of the checkout's branch onto its default branch, or takes the one that is open already, and gives it the text unless it was written for the same commit, also when another run opened it at the same moment. GitLab keeps one open merge request per branch, so one onto another target fails the call, naming it. `companyGitlab.updateMergeRequest(mergeRequest, text)` writes new text, unless someone edited it since `describe` read it: then the person is asked whether to overwrite the edit first. A merged or closed merge request keeps its text. `companyGitlab.mergeRequest(reference)` reads one, and `companyGitlab.mergedMergeRequest(repository)` finds the one the run opened that merged the checkout's branch, for a run that starts over after it was delivered; a merge by another run or a person doesn't count. A merge request is named by its project and its iid, the number after `!`: `{ repository: 'team/backend/api', number: 7 }`.

### Review

`companyGitlab.review(mergeRequest, { comments, pipelineFailed }, { every, toleratedOutage })` watches a merge request until it's merged or closed. `comments` gets the notes reviewers wrote since the last look, on lines (`diff-note`) and on the merge request (`note`); GitLab's system notes and the run's own are left out. Before the handler runs, each note gets 👀 and a "👀 Reading..." reply in its thread, which the first answer replaces; a note on its own becomes a thread with the first reply, so every answer is next to what it answers. In a project that requires every thread to be resolved before merging, such a thread needs resolving too. Each item has an id such as `note/12`, which `companyGitlab.reply(mergeRequest)` answers. `pipelineFailed` gets the failed jobs of the head commit's pipeline, once per commit, once the pipeline has completed. A job that may fail is left out.

`companyGitlab.triage(agent, repository, { mergeRequest, comments })` has the agent sort a round of notes into questions, changes it will make and changes it won't, in a loop that changes nothing. It answers the questions and the declined changes, puts the plan under each change it will make, and resolves to those changes.

`companyGitlab.pipelinePasses(mergeRequest, { checkout, every, appearWithin, toleratedOutage })` is a check for `verify`: it waits for the head commit's pipeline to complete and reports each failed job as a finding. With `checkout`, the commit is the one last pushed from that checkout: GitLab updates a merge request's head a few seconds after a push, so a check right after a push would otherwise look at the commit before it. The merge request's own pipeline counts first, the one GitLab gates the merge on: a merged results pipeline, which runs on GitLab's merge of the head into the target, counts as the head's. A pipeline that waits on a manual job counts as completed: nothing runs until someone starts it, so `review` reports the jobs that failed before it, if any, and a check that waits for it doesn't hang. A project without CI passes once no pipeline appeared within `appearWithin` (10 minutes).

### Packages

`companyGitlab.publishedPackages(mergeRequest, 'nuget')` resolves to the packages the merge published: it waits for the pipeline of the commit the merge left on the target branch, then lists the packages of that type in the project's package registry that this pipeline built, `{ name, version }` each, once GitLab has processed them. A package GitLab couldn't process fails the call. A merge request that isn't merged, a failed pipeline, one that waits for a person to start a job, or none within `appearWithin`, fails the call, since the packages a dependent project would take don't exist, or may not yet. GitLab may take `processWithin` (10 minutes) to process the uploaded packages.

### Webhooks

`@mesh-flow/gitlab/hooks` has GitLab's events as zod schemas, per GitLab: `gitlab.connect({ url })` or `gitlab.public` gives `mergeRequestEvent(action)`, `mergeRequestNote` and `pipelineEvent(status)` of that GitLab, which a delivery from a project on another GitLab doesn't fit. `gitlab.triggerOptions` has GitLab's secret header (`x-gitlab-token`) and delivery header (`idempotency-key`, which stays the same when GitLab retries or resends a delivery; GitLab before 17.4 doesn't send it, and the engine tells deliveries apart by a hash of the body then) filled in:

```ts
import { webhook } from '@mesh-flow/core'
import { gitlab } from '@mesh-flow/gitlab/hooks'
import { release } from './workflows/release.mts'

const companyGitlab = gitlab.connect({ url: 'https://gitlab.example.com' })
const merged = companyGitlab.mergeRequestEvent('merge').transform((event) => ({
	repository: event.project.path_with_namespace,
}))
export const onMerge = webhook(release, merged, { name: 'release-on-merge', ...gitlab.triggerOptions })
```

A delivery that doesn't fit a schema, such as a merge request that was only updated, is skipped with a `200` before the engine makes a sandbox, so GitLab doesn't disable the webhook for it. `mergeRequestNote` leaves out the notes a connector wrote, such as the run's own replies, so a workflow that answers notes isn't started again by its answers. `pipelineEvent` also takes pipelines of the default branch and of tags; extend it with a `merge_request` object to take only those of a merge request.

Set the webhook's secret with `mesh-flow webhook secret <webhook> --generate` and paste it into GitLab as the webhook's secret token, with the webhook URL `mesh-flow serve --webhook-port` prints.

## The host half

`@mesh-flow/gitlab/host` is what the engine loads: `connector`, with the host halves of every tool. Each call names its GitLab, which has to be one the run's app connects to, or gitlab.com, and they take that GitLab's session (`sessionCredentialOf(url)`, for a GitLab with a client ID, renewed when it is about to run out) or token (`tokenCredentialOf(url)`, such as `gitlab/gitlab.example.com/token`) from the gateway's credential store on every call, so a changed credential counts at once, ask for a sign-in when a GitLab with a client ID has no session or ended it, try reads again when the connection drops or GitLab answers 500, 502, 503, 504 or 429 (never a write, which may have gone through), report what may still pass after that as transient, and keep one bare clone per GitLab and project in the connector's directory in the engine's home. They speak to GitLab's REST API through a small `fetch` client of the connector's own rather than gitbeaker, which can't take a call's abort signal and retries writes: [decisions.md](../../docs/decisions.md#connectors) has the reasons. For a test, `gitlabHostTools` points them at servers of your own:

```ts
import { defaultFetchRetry, gitlabHostTools } from '@mesh-flow/gitlab/host'

const tools = gitlabHostTools({
	directory: '/tmp/gitlab-host',
	fetch: (input, init) => fetch(String(input).replace('https://gitlab.example.com', 'http://127.0.0.1:4010'), init),
	remoteUrl: (_site, project) => `file:///tmp/remotes/${project}.git`,
	retry: { ...defaultFetchRetry, waits: [] },
})
```

`retry` sets how requests are tried again (`defaultFetchRetry`: five attempts over about fifteen seconds); a test can turn it off as above, so a failing server fails at once.

## Development

```sh
pnpm --filter @mesh-flow/gitlab typecheck
pnpm --filter @mesh-flow/gitlab test
pnpm --filter @mesh-flow/gitlab build
```

Tests run against an in-memory GitLab API and a local bare repository, so they need no token and no network. They need `git` on the machine.
