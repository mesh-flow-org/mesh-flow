# `@mesh-flow/atlassian`

The Atlassian connector for mesh-flow. A connector gives workflows one outside system; this one gives them Jira and Confluence, on Atlassian Cloud and on Data Center: functions for code, tools for agents, and Jira's webhooks for triggers. Several sites of each in one app if need be, with their URLs in code. Whatever needs a token runs on the host through the gateway; the sandbox never has one, and needs no network for Atlassian at all.

## Install

```bash
pnpm add @mesh-flow/atlassian@alpha
```

The packages are on the `alpha` dist-tag until the first stable release. Update all `@mesh-flow/*`
packages together while on alpha: alphas may break each other. Setting up an app is in
[`@mesh-flow/engine`](../engine/README.md#install-it-in-your-app).

## Setup

A Jira's or a Confluence's URL is config, in the workflow repository's code: connect to it once, in a module of your own, and import the connection where a workflow uses it. Jira and Confluence each have a connection of their own, so they may be on different sites, and an app may connect to several of each.

```ts
// atlassian/sites.mts
import { confluence, jira } from '@mesh-flow/atlassian'

export const companyJira = jira.connect({
	url: 'https://jira.example.com',
})

export const companyWiki = confluence.connect({
	url: 'https://wiki.example.com',
})
```

Install the package where `mesh-flow serve` runs and add it as a connector:

```sh
pnpm add @mesh-flow/atlassian
mesh-flow connector add @mesh-flow/atlassian
```

A site at `<name>.atlassian.net` is Atlassian Cloud; any other is Data Center. A Cloud site with a custom domain is still connected to at its `atlassian.net` address, as Atlassian's REST API only answers there. On Cloud, Confluence is at `/wiki` on the site, which the connector adds; `confluence.connect` takes the site's URL with or without it.

Each site's credentials are named after its host and path, so they only ever go to the site they were set for. A Data Center site takes a personal access token, one per site, also when Jira and Confluence share a sign-in page:

```sh
mesh-flow credential set atlassian/jira.example.com/token < jira-token.txt
mesh-flow credential set atlassian/wiki.example.com/token < wiki-token.txt
```

A Cloud site takes the email of an account and an API token of that account, which Jira and Confluence on that site share:

```sh
echo 'bot@example.com' | mesh-flow credential set atlassian/example.atlassian.net/email
mesh-flow credential set atlassian/example.atlassian.net/token < api-token.txt
```

`mesh-flow deploy`, a trigger and the UI's settings name the ones still missing. Every call reads them again, so a changed token counts at once. A run reaches the sites its app connects to with `jira.connect` or `confluence.connect` in a module, so at load time rather than inside a workflow; a call for any other site is refused before anything is sent.

## Usage

```ts
// workflows/develop.mts
import { JiraIssueParameters } from '@mesh-flow/atlassian'
import { succeed, workflow, workspace, type Agent } from '@mesh-flow/core'
import { companyJira, companyWiki } from '../atlassian/sites.mts'

// The workflow repository's own agent: packages ship none.
declare const planner: Agent

const Research = workspace.folder('research', { description: 'Research notes', minFiles: 1 })

export const develop = workflow('develop', JiraIssueParameters, async ({ parameters }) => {
	const story = await companyJira.collect(parameters.key)
	await companyJira.transition(story, 'In Progress')

	await planner.loop`
		Research ${story}. Find related issues with ${companyJira.search} and read them with ${companyJira.dump}.
		Look for the team's guidelines with ${companyWiki.search} and read them with ${companyWiki.dump}.
		Write your findings in ${Research}, then ${succeed(Research)}.
	`

	await companyJira.comment(story, 'Research is done, planning next.', { key: 'progress' })
})
```

An issue or a page remembers the site it came from, and the connection of another site refuses it, so two Jiras in one workflow never mix. Two connections' tools can't share one loop, as they have the same names.

### Jira

Each function below is one of a connection's, written here as `companyJira` or `companyWiki`.

`JiraIssueParameters` is what a workflow on one issue takes, `{ key }`, where `jira.key` is an issue key such as `PROJ-123`; a workflow that takes more declares `{ ...JiraIssueParameters, reviewer: z.string() }`.

- `collect(issue)` reads the issue, with its comments, links and subtasks, and writes it as Markdown into `jira/` in the workspace. In a prompt it renders as that file's absolute path, so the agent reads as much of it as it needs, also from inside a checkout.
  - The issue's metadata (key, summary, URL, type, status, priority, assignee, reporter, labels, components, parent, dates, links, subtasks and attachments) is YAML frontmatter. The body is its description and comments, as Jira renders them, turned into Markdown; tables stay HTML.
  - A mention of a person is `` `@mention({ name: "Rita Reporter", email: "rita@example.com", id: "5b10" })` ``. The connector asks the site who it is; the email is left out where the site keeps it private, as Cloud often does, and `id` is the account id on Cloud and the username on Data Center. A person the site can't tell about keeps the name and id the mention links to.
  - Image attachments of up to 5 MB each, and 20 MB per issue in all, are brought into the workspace next to the issue's file, in a folder named after the issue, and the description and comments link to that copy, in tables too. Every attachment is listed in the frontmatter: by its `file`, relative to the issue's file, when it was brought, and by its `url` on the site otherwise. Only files on the site itself are read, so the token never goes elsewhere.
- `dump` is the same for agents: a tool that takes a key and answers with the dump's path.
- `search` is a tool, and a function for code: it takes JQL and a `limit` (default 20, at most 100) and answers with keys, summaries, statuses, types and whether more issues match.
- `transition(issue, status)` moves an issue to a status, by name and without regard to case, through the transition of its workflow that leads there. It does nothing when the issue has that status already, and throws, naming the statuses it can move to, when no transition leads there.
- `comment(issue, body, { key })` comments in Markdown, which becomes Atlassian Document Format on Cloud and wiki markup on Data Center. With a `key`, commenting again with the same key updates the earlier comment instead of adding one, so a rerun stays tidy; each key's comment id is kept in an issue property of its own, `mesh-flow.comment.<hash of the key>`. Comments with one key wait for each other, so two at once post one comment. A comment a person deleted is posted again. A run stopped between posting a comment and keeping its id posts that comment once more on its rerun. Every comment ends in a line that names `@mesh-flow/*` and the run.

Each takes an issue by its key or as `collect` gave it.

### Confluence

- `collect(page)` reads a page, by its id or its URL, and writes it as Markdown into `confluence/` in the workspace, with its id, title, URL, space, version and last update as YAML frontmatter, and mentions written as for an issue; in a prompt it renders as that file's absolute path.
- `dump` is the same for agents.
- `search` is a tool, and a function for code: it takes the words to look for, a space key to look in and a `limit` (default 20, at most 50), and answers with ids, titles, spaces, URLs and excerpts.

Confluence is read through REST API v1, which Cloud and Data Center share; on Cloud it's under `/wiki`, which the connector adds to the site.

### Webhooks

`@mesh-flow/atlassian/hooks` has Jira's events as zod schemas, per Jira: `jira.connect({ url })` gives `issueCreated`, `issueUpdated` and `commentCreated` of that Jira, which a delivery about an issue on another Jira doesn't fit, and `jira.triggerOptions` has the signature Jira sends for a webhook with a secret (`x-hub-signature`) and its delivery header (`x-atlassian-webhook-identifier`) filled in. Each Jira's `onIssueLabeled` is a ready-made trigger:

```ts
import { jira } from '@mesh-flow/atlassian/hooks'
import { defineMeshFlow, image, userTrigger } from '@mesh-flow/core'
import { companyJira } from './atlassian/sites.mts'
import { develop } from './workflows/develop.mts'

// The webhooks of the Jira the workflows connect to.
const jiraHooks = jira.connect({
	url: companyJira.url,
})

export default defineMeshFlow({
	sandbox: image({ name: 'node:26-bookworm' }),
	workflows: [
		userTrigger(develop),
		// Labelling an issue ai-develop starts develop with { key }. Only compiles for a workflow that takes JiraIssueParameters.
		jiraHooks.onIssueLabeled(develop, 'ai-develop'),
	],
})
```

Point a Jira webhook for updated issues at it, with a secret. Jira's changelog can't be filtered by structure alone, so an update that doesn't add the label ends as a skipped run once the sandbox started; narrow the webhook in Jira with JQL, such as `labels = ai-develop`, so few others arrive. The run's own transitions and comments on the issue are updates too, and still match that JQL: each starts a sandbox that ends as a skipped run. Leaving the statuses the run moves an issue to out of the JQL, such as `labels = ai-develop AND status = "To Do"`, keeps most of them out. A Jira's `issueCreated`, `issueUpdated` and `commentCreated` work with `webhook` and `jira.triggerOptions` for anything else.

Set the webhook's secret with `mesh-flow webhook secret <webhook> --generate` and paste it into Jira as the webhook's secret, with the webhook URL `mesh-flow serve --webhook-port` prints.

On Data Center, a webhook has a secret, and so a signature, only on recent versions; the engine needs one, so an older site can't start runs this way. A delivery without `x-atlassian-webhook-identifier` is told apart by a hash of its body, which holds a timestamp, so a redelivery still reuses its run.

## In the run view

`mesh-flow ui` shows each issue that `collect` read as a card: its key, type, status, summary, priority, assignee and labels, in the look of Jira's own cards, under a line such as "Read PROJ-123 from Jira". The card opens the issue in Jira, in a new tab, unless the site's address is `http:`: then it's only a card. The UI loads it from the package's `./ui` entry point, so there's nothing to set up. When the UI has another version of rooted than this package was built for, the call shows as the generic bar, so update the two together.

## The host half

`@mesh-flow/atlassian/host` is what the engine loads: `connector`, with the host halves of every tool, and `atlassianHostTools` for a test that points them at a fake. Each call names its site, which has to be one the run's app connects to, and takes that site's credentials: `credentialNamesOf('https://jira.example.com')` names them.

```ts
import { atlassianHostTools, defaultFetchRetry } from '@mesh-flow/atlassian/host'
import { duration } from '@mesh-flow/duration'

// A site that answers every request with an empty object, and retries once, almost at once.
const answersItself: typeof fetch = async () => new Response('{}', { headers: { 'content-type': 'application/json' } })
const retry = {
	...defaultFetchRetry,
	waits: [duration.of('1ms')],
}
const tools = atlassianHostTools({ fetch: answersItself, retry })
```

Reads, searches and updates that Jira or Confluence didn't answer within half a minute, or answered 500, 502, 503, 504 or 429, are sent again, as by the code host connectors: up to five times over about fifteen seconds (`defaultFetchRetry`), or after the wait a `retry-after` asks for (`atlassianResends` says which requests). A failure that may still pass after that reaches the sandbox marked transient. A look-up of who a mention names is tried once: without an answer, the mention keeps what its link holds. A request that makes something, a comment or a transition, is sent once, since a retry after a lost answer would make it twice: a transition whose answer was lost counts as made when the issue has the status after all.

## Development

```sh
pnpm --filter @mesh-flow/atlassian typecheck
pnpm --filter @mesh-flow/atlassian test
pnpm --filter @mesh-flow/atlassian build
```

Tests run against in-memory Jira and Confluence sites, so they need no token and no network.

`test/jira.spec.md` and `test/confluence.spec.md` hold the whole Markdown an agent reads for one rich issue and one rich page, next to the tests that write them. A change to what the connector writes shows up there as a diff; after checking it, accept it with `pnpm --filter @mesh-flow/atlassian test -u`.
