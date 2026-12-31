# `@mesh-flow/atlassian`

The Atlassian connector for mesh-flow. A connector gives workflows one outside system; this one gives them Jira and Confluence on Atlassian Cloud: functions for code, tools for agents, and Jira's webhooks for triggers, with the sites' URLs in code. Whatever needs a token runs on the host through the gateway; the sandbox never has one, and needs no network for Atlassian at all.

## Install

```bash
pnpm add @mesh-flow/atlassian@alpha
```

The packages are on the `alpha` dist-tag until the first stable release. Update all `@mesh-flow/*`
packages together while on alpha: alphas may break each other. Setting up an app is in
[`@mesh-flow/engine`](../engine/README.md#install-it-in-your-app).

## Setup

Where an organization's Jira and Confluence are is config, in the workflow repository's code: connect to them once, in a module of your own, and import the connection where a workflow uses it. Each is named by its own `<name>.atlassian.net` site, so they may be on one site or on two. Atlassian's REST API doesn't answer on a custom domain, so a custom domain isn't taken. Confluence is at `/wiki` on its site, which the connector adds, so its URL may be given with or without it.

```ts
// sites/atlassian/hosts.mts
import { atlassian } from '@mesh-flow/atlassian'

export const companyAtlassian = atlassian.cloud({
	jira: 'https://example.atlassian.net',
	confluence: 'https://example-wiki.atlassian.net',
})
```

An app that uses only one of them names only that one, and its connection has only that product.

Install the package where `mesh-flow serve` runs, add it as a connector, and set the Atlassian account the runs act as: its email and an API token of it, made at id.atlassian.com without scopes. One account signs in to every Cloud site, so Jira and Confluence share it.

```sh
pnpm add @mesh-flow/atlassian
mesh-flow connector add @mesh-flow/atlassian
echo 'bot@example.com' | mesh-flow credential set atlassian/cloud/email
mesh-flow credential set atlassian/cloud/token < api-token.txt
```

`mesh-flow deploy`, a trigger and the UI's settings say when they're missing. Every call reads them again, so a changed token counts at once. They only go to the sites the app connects to. A run reaches only the sites its app names with `atlassian.cloud`. Call it in a module, so the sites are known at load time, not inside a workflow. A call for any other site is refused before anything is sent.

The token is an API token of that account made without scopes: a site's address doesn't take a token with scopes. A site that doesn't take the account answers as to someone signed out, and Jira then says an issue isn't there. So when a call is refused or finds nothing, the connector asks the site who the account is (`/rest/api/3/myself`, or `/wiki/rest/api/user/current`), and when no one, the call fails saying which credentials to check and how to test them, rather than with the site's answer.

## Usage

```ts
// workflows/develop.mts
import { JiraIssueParameters } from '@mesh-flow/atlassian'
import { succeed, workflow, workspace, type Agent } from '@mesh-flow/core'
import { companyAtlassian } from '../sites/atlassian/hosts.mts'

// The workflow repository's own agent: packages ship none.
declare const planner: Agent

const Research = workspace.folder('research', { description: 'Research notes', minFiles: 1 })

export const develop = workflow('develop', JiraIssueParameters, async ({ parameters }) => {
	const story = await companyAtlassian.jira.collect(parameters.key)
	await companyAtlassian.jira.transition(story, 'In Progress')

	await planner.loop`
		Research ${story}. Find related issues with ${companyAtlassian.jira.search} and read them with ${companyAtlassian.jira.dump}.
		Look for the team's guidelines with ${companyAtlassian.confluence.search} and read them with ${companyAtlassian.confluence.dump}.
		Write your findings in ${Research}, then ${succeed(Research)}.
	`

	await companyAtlassian.jira.comment(story, 'Research is done, planning next.', { key: 'progress' })
})
```

An issue or a page remembers the site it came from, also one a search found, and the connection of another site refuses it.

Each function below is one of the connection's, `companyAtlassian.jira` or `companyAtlassian.confluence`.

### Jira

`JiraIssueParameters` is what a workflow on one issue takes, `{ key }`, where `jira.key` is an issue key such as `PROJ-123`; a workflow that takes more declares `{ ...JiraIssueParameters, reviewer: z.string() }`.

- `collect(issue)` reads the issue, with its comments, links and subtasks, and writes it as Markdown into `jira/` in the workspace. In a prompt it renders as that file's absolute path, so the agent reads as much of it as it needs, also from inside a checkout.
  - The issue's metadata (key, summary, URL, type, status, priority, assignee, reporter, labels, components, parent, dates, links, subtasks and attachments) is YAML frontmatter. The body is its description and comments, as Jira renders them, turned into Markdown; tables stay HTML.
  - A mention of a person is `` `@mention({ name: "Rita Reporter", email: "rita@example.com", id: "5b10" })` ``. The connector asks the site who it is; the email is left out where the site keeps it private, as Cloud often does, and `id` is the account id. A person the site can't tell about keeps the name and id the mention links to.
  - Image attachments of up to 5 MB each, and 20 MB per issue in all, are brought into the workspace next to the issue's file, in a folder named after the issue, and the description and comments link to that copy, in tables too. Every attachment is listed in the frontmatter: by its `file`, relative to the issue's file, when it was brought, and by its `url` on the site otherwise. Only files on the site itself are read, so the token never goes elsewhere.
- `dump` is the same for agents: a tool that takes a key and answers with the dump's path.
- `search` is a tool, and a function for code: it takes JQL and a `limit` (default 20, at most 100) and answers with keys, summaries, statuses, types and whether more issues match.
- `transition(issue, status)` moves an issue to a status, by name and without regard to case, through the transition of its workflow that leads there. It does nothing when the issue has that status already, and throws, naming the statuses it can move to, when no transition leads there.
- `comment(issue, body, { key })` comments in Markdown, which becomes Atlassian Document Format. With a `key`, commenting again with the same key updates the earlier comment instead of adding one, so a rerun stays tidy; each key's comment id is kept in an issue property of its own, `mesh-flow.comment.<hash of the key>`. Comments with one key wait for each other, so two at once post one comment. A comment a person deleted is posted again. A run stopped between posting a comment and keeping its id posts that comment once more on its rerun. Every comment ends in a line that names `@mesh-flow/*` and the run.

Each takes an issue by its key or as `collect` gave it.

### Confluence

- `collect(page)` reads a page, by its id or its URL, and writes it as Markdown into `confluence/` in the workspace, with its id, title, URL, space, version and last update as YAML frontmatter, and mentions written as for an issue; in a prompt it renders as that file's absolute path.
- `dump` is the same for agents.
- `search` is a tool, and a function for code: it takes the words to look for, a space key to look in and a `limit` (default 20, at most 50), and answers with ids, titles, spaces, URLs and excerpts.

Confluence is read through REST API v1, under `/wiki` on its site, which the connector adds.

### Webhooks

`@mesh-flow/atlassian/hooks` has Jira's events as zod schemas, per Jira: `jira.connect({ url })` gives `issueCreated`, `issueUpdated` and `commentCreated` of that Jira, which a delivery about an issue on another Jira doesn't fit, and `jira.triggerOptions` has the signature Jira sends for a webhook with a secret (`x-hub-signature`) and its delivery header (`x-atlassian-webhook-identifier`) filled in. Each Jira's `onIssueLabeled` is a ready-made trigger:

```ts
import { jira } from '@mesh-flow/atlassian/hooks'
import { defineMeshFlow, image, userTrigger } from '@mesh-flow/core'
import { companyAtlassian } from './sites/atlassian/hosts.mts'
import { develop } from './workflows/develop.mts'

// The webhooks of the Jira the workflows connect to.
const jiraHooks = jira.connect({
	url: companyAtlassian.jira.url,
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

Set the webhook up in Jira's own settings (System, WebHooks). A delivery is matched to its Jira by the issue's `self` link, which has to be on the Jira's `<name>.atlassian.net` site, so a delivery that links it through another address, such as an app's `api.atlassian.com`, fits none of the events.

A delivery without `x-atlassian-webhook-identifier` is told apart by a hash of its body, which holds a timestamp, so a redelivery still reuses its run.

## In the run view

`mesh-flow ui` shows each issue that `collect` read as a card: its key, type, status, summary, priority, assignee and labels, in the look of Jira's own cards, under a line such as "Read PROJ-123 from Jira". The card opens the issue in Jira, in a new tab, unless the site's address is `http:`: then it's only a card. The UI loads it from the package's `./ui` entry point, so there's nothing to set up. When the UI has another version of rooted than this package was built for, the call shows as the generic bar, so update the two together.

## The host half

`@mesh-flow/atlassian/host` is what the engine loads: `connector`, with the host halves of every tool, and `atlassianHostTools` for a test that points them at a fake. Each call names its site, which has to be one the run's app connects to, and takes the Atlassian account's credentials, which `cloudCredentialNames` names (`atlassian/cloud/email`, `atlassian/cloud/token`).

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
