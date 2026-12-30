# `@mesh-flow/ui`

The mesh-flow UI: the runs and their requests, starting a workflow from its button, and the settings (provider keys and credentials), in a browser on the machine the engine runs on. It's a wireframe on purpose: plain elements, borders, greys. The design comes later.

## Install

```bash
pnpm add @mesh-flow/ui@alpha
```

The packages are on the `alpha` dist-tag until the first stable release. Update all `@mesh-flow/*`
packages together while on alpha: alphas may break each other. Setting up an app is in
[`@mesh-flow/engine`](../engine/README.md#install-it-in-your-app).

The page is a [rooted](https://github.com/rooted-org/rooted) app. Its server, which `mesh-flow ui` loads, serves the page and an API over the engine's control socket and the home's settings, on 127.0.0.1 only.

## Use

Install it where `mesh-flow` runs, the same as a connector, and serve it:

```bash
pnpm add @mesh-flow/ui
mesh-flow ui                # serves it where the app's `ui` config says, else on 4800 or the next free port, and prints the address
mesh-flow ui --port 5000    # tries 5000 first, whatever the config says
mesh-flow ui --strict-port  # fails when the port is taken
mesh-flow dev --ui      # in the app's repository: serves it next to the app's watch and an engine
```

Open the address it prints in the browser you choose: its token lets one browser in. That browser stays let in when the UI starts again on the same port, so open tabs and bookmarks keep working: the session its cookie holds is kept in the engine's home (`ui-session.key`). Remove that file to let every browser out. Credentials, connectors and removing a provider's key work without a running engine; the providers, setting a key, runs and triggers need `mesh-flow serve`, since the deployed app declares the providers and a key is set for where its provider sends it. Ctrl+C stops it. The page needs a current browser: Chrome 117, Firefox 119 or Safari 17.4, or later.

To serve it from code of your own:

```ts
import { serveUi } from '@mesh-flow/ui/server'

const stopping = new AbortController()
const served = await serveUi({
	home: '/home/me/.local/share/mesh-flow',
	keychain: true,
	port: 4800,
	abortSignal: stopping.signal,
})
console.log(served.url)

stopping.abort()
await served.closed
```

## Access

The server listens on 127.0.0.1 and lets in only the browser that opened its address:

| Check | Answer when it fails |
|---|---|
| the `Host` header is the address it listens on, so a site pointing its own name at 127.0.0.1 (DNS rebinding) gets nothing | 403 |
| the request comes from the UI's own page or from opening its address: `Sec-Fetch-Site` is `same-origin` or `none`, and `Origin`, when sent, is the UI's own. A page on another port of 127.0.0.1 counts as the same site to the browser, so the cookie alone wouldn't keep it out | 403 |
| `?token=` is the printed token; it's swapped for an `HttpOnly`, `SameSite=Strict` cookie named after the port (`mesh-flow-ui-4800`), so two UIs keep their own, and dropped from the address bar. The cookie holds a session kept in the home, never the token, so it outlives a restart on the same port | 401 |
| every other request has that cookie | 401 |
| a change is sent as JSON, which a form on another site can't send without asking first | 415 |

Every answer has a `Content-Security-Policy` that lets the page run only its own scripts and its one import map, by its hash, since a run's events come from the sandbox and can carry prompt-injected text, which the page shows as text.

This is the local way in. The token only goes to the terminal, never on a command line that other users of the machine can read; they can still reach the control socket's named pipe on Windows. Hosted (roadmap step 7), a sign-in per user takes its place in front of the same routes; the page only knows it talks to `/api` with a cookie.

## The API

| Route | Does |
|---|---|
| `GET /api/engine/status` | `{ running }`: whether an engine answers on the home's socket |
| `/api/engine/runs`, `/runs/:run`, `/runs/:run/input`, `/runs/:run/events`, `/runs/:run/log`, `/runs/:run/output`, `/runs/:run/answers/:request`, `/runs/:run/stop`, `/resume`, `/restart`, `/archive`, `/unarchive` | the engine's control API, the same calls as the CLI; 503 when no engine runs |
| `GET /api/engine/events` | the engine's event stream, as server-sent events: which run, sign-in or connector session changed, when a deploy starts or ends building a sandbox image, and a heartbeat every 15 seconds |
| `GET /api/engine/runs/:run/events` as `text/event-stream` | one run's stream: its record and its events, first all of them and then each change, and the changes to sign-ins and image builds it may wait on |
| `GET /api/engine/connectors` | the connectors the engine loaded, which sign in, and whether each is signed in where the connector can tell |
| `GET /api/engine/sign-ins`, `POST /api/engine/sign-ins/:connector` | sign-ins under way, and waiting for one |
| `GET /api/engine/app`, `GET /api/engine/app/missing`, `GET /api/engine/app/building` | the deployed app (`null` before the first deploy), what it still needs before it can run, and the sandbox image a deploy is building (`null` when none is) |
| `GET /api/settings/providers`, `GET /api/settings/providers/:name/models`, `PUT` and `DELETE /api/settings/providers/:name/key` | the providers the deployed app's config declares, whether each has a key, the models a provider with a key lists (asked of the provider), and setting and removing a key, as `mesh-flow provider`; all but `DELETE` are 503 when no engine runs |
| `/api/settings/credentials`, `/credentials/:name` | credential names, setting and removing them; values never come back |
| `GET /api/settings/connectors` | the connector packages the engine loads |
| `GET /api/connector-ui` | the views those packages ship: where the page loads each package's from, or why it leaves them off |

A package's views themselves are at `/connector-ui/<package>/ui.mjs`, behind the same access check.

Deploying isn't in it: that stays with the CLI and CI.

A tab follows one stream at a time: the run page's own stream takes the place of the engine's while it's open. A browser keeps six connections to an HTTP/1.1 address, and each open stream holds one, so many tabs of the UI at once can leave a tab waiting for a connection.

## The pages

| Page | Shows | Does |
|---|---|---|
| `/` and `/runs/` | a bar when the app still needs settings, which links to the settings page of the first of them, and every run that isn't archived: workflow, status, what it waits on; those that need someone on top | open a run, start a new one when the app has a user trigger (the New run button is off while the app still needs a setting, such as a provider's key, and checks again once the tab is back in view, since a setting set from the command line sends no change); continue (asking first, as on the run's page), resume, archive or unarchive a run in its row; show the archived runs instead |
| `/runs/:id/` | its status, the input it was started with, what it waits on, its steps as bars, with the newest line a running host tool call from code wrote to the run's log under its input (read every two seconds while the run isn't over; an app built on an older `@mesh-flow/core` doesn't say which call wrote a line, so its runs show none), its usage (so far while it goes on) | answer a question, stop, resume, continue (a restart, which asks first when the run started on another build than the deployed one), archive, unarchive; follows the newest steps until scrolled up, then a Tail button follows them again; Show the log opens its log page |
| `/runs/:id/log/` | the end of what the run's runtime wrote in the sandbox while it runs, and the run's log: what the engine did for it and what its host tools wrote, such as git's commands and progress, each line with its time and who wrote it; asks for each every two seconds on its own, so a sandbox that doesn't answer doesn't hold up the log, and reads every page of the log until it has the newest line | follows the newest line until scrolled up, then a Tail button follows it again; Back to the run |
| `/triggers/` | the app's version and its triggers: a schedule's cron, a webhook's secret set or not | start a workflow from its user trigger |
| `/start/` | the app's user triggers, when it has more than one | pick one |
| `/start/:trigger/` | what the app still needs, then the workflow's parameters | set what's missing, start the run |
| `/settings/` | the settings pages, credentials first, and what each is for; on each page the settings menu says how many settings the app still needs from it | go to one |
| `/settings/providers/` | what the app still needs that's a change to the config, such as a model no provider offers; the providers the app's config declares, in the order models are looked up: kind, base URL, whether each has a key, and, for one with a key, its models (asked of the provider) and which agents can use | a link to the key on the credentials page, which opens its form |
| `/settings/credentials/` | credential names, never values, every declared provider's key (`provider/<name>`), set or not, and the credentials the app still needs, marked at the top, with why a stored one is still needed | add one or generate a webhook secret, set or replace one from its row, each in a light box, or remove it (a stored provider key whose provider the config doesn't declare can only be removed) |
| `/settings/connectors/` | the connectors the app still needs; connector packages; with a running engine, the connectors it loaded with their sessions, kept up to date, and the sign-ins under way with their URL and code | sign in, or sign in again |

Questions, such as whether to continue a run on another build, and the forms that set a credential or a key open in a light box over the page: Escape, Close or a click beside it closes it without sending anything, and it closes by itself once the value is sent. When a connector's sign-in hands out a code, such as AWS's device authorization, a light box on whatever page is open says where to sign in and with which code, with a button that opens the sign-in page in a small window at the browser's left, so the code stays in sight. The box closes by itself once the sign-in is over, with its window, or shows the next code when the sign-in hands out another one. A Sign in on the connectors page opens that window with the click, since a browser only lets a click open one, and the sign-in page shows in it once the code is there; unused, it closes when the sign-in answers or the page goes away. A second click brings the same window to the front. A blocked window leaves the link. Focus goes back to what opened a light box once it closes.

Runs and sign-ins update as they change. The runs list and the sign-ins follow the engine's event stream and refetch what changed; the run view follows that run's own stream, which sends its record and events, so it needs no other request. A stream that goes quiet for 35 seconds counts as dead; while it's down the page says so, refreshes every two seconds and connects again, and every connect is a new stream that starts over from what is now. The streams sit behind the same access check as every other route.

The run view reads top to bottom as bars, one per step: a tool call from code (titled by its `describe` line), an agent (its text, with its calls as chips that open their input and result), a question, a wait, and a node of `inDependencyOrder` with its own bars inside. Polls (core `poll`, such as `github.review` and `checksPass` looking at GitHub) fold into one waiting bar per thing waited for, until something else happens; a failed look shows its calls. Bars are closed but for the latest, running and failed ones, unless you open or close them; a step or call with nothing to show, such as a note, is a plain bar or chip that doesn't open. A restart's note opens the attempt it started. A call whose connector ships a view for it shows that, always in full, instead of a bar, with only its title and time above it. The page follows the newest step down until you scroll up, and again once you scroll back to the bottom.

Forms for a JSON Schema (workflow parameters, input requests) come from `SchemaForm`: an object of text, numbers, yes or no, options and fixed values gets a field each, with a group of fields for each object in it, such as `{ issue: { repository, number } }`; a fixed value (a JSON Schema `const`, from `z.literal`) is shown, not asked for. Anything else gets a JSON text area. The value is checked against the schema before it's sent. `FixForm` shows the form that sets a missing setting: a provider's key or a credential. A model no provider in the config offers only gets its message: that's a change to the config in git.

## Views of a connector's calls

A first-party connector (`@mesh-flow/*`) can show its own tool calls in the run view, as cards. Its tool picks what a card needs with [`display`](../core/README.md#tools), and its `./ui` entry point exports a view per tool name:

```ts
import { component } from '@rooted/components'
import { connectorUi, type ToolViewOptions } from '@mesh-flow/ui/connector'
import { z } from 'zod'
import styles from './issue-card.css?inline'

const ShownIssue = z.object({ key: z.string(), summary: z.string() })
type ShownIssue = z.infer<typeof ShownIssue>

const IssueCard = component<ToolViewOptions<ShownIssue>>({
	name: 'tracker-issue-card',
	onMount({ append, element, options }) {
		const { key, summary } = options.display
		append(
			element('p', {
				classes: 'tracker-issue-card',
				textContent: `${key}: ${summary}`,
			}),
		)
	},
})

export const ui = connectorUi({
	trackerIssue: {
		display: ShownIssue,
		styles,
		view: IssueCard,
	},
})
```

- The page adds each view's CSS once, for the whole page: keep it under one class named after the connector and the view. Give the classes inside it names of their own too, such as `.issue-title`: the page's own `.title` would reach into the card.
- The page makes a view again whenever the run changes, and aborts the old one's `signal`: draw it from `display` alone, keep nothing in it, and pass `signal` to anything it waits for.
- What a run shows was written in its sandbox and can carry injected text: set it as `textContent`, never as HTML, and check the scheme of a link.
- Build `./ui` for the browser as one file, with `@rooted/components`, `@rooted/store` and `zod` external: the page shares its own copies through an import map. Declare those as dependencies or peers. When the page has a version outside the range, the views stay off. Any other dependency goes into the file.
- The generic bar shows whenever the view can't: the call failed, its `display` is missing or doesn't fit the schema, the view throws, or another connector has a view for the same tool. Except for a failed call, which says why itself, the browser's console says why. The UI only sees what the view itself throws: rooted catches an error in a component the view creates, and leaves that part empty.
- The UI finds a connector you add while it runs once the page reloads. One you update needs a restart of the UI.

## Develop

```bash
pnpm --filter @mesh-flow/ui build   # the server into dist, the page into dist/app
pnpm --filter @mesh-flow/ui test
```

The browser test runs the built page against a stand-in engine, in Chrome, or in the Chromium at `CHROMIUM_PATH`. It saves a screenshot of each page it checks to `test-results/screenshots/` (`takeScreenshot(page, 'runs')` in `test/support/screenshot.mts`), which CI uploads as the `ui-screenshots` artifact, so a pull request can show what a change looks like.

The page lives in `app/`, a rooted app laid out in vertical slices (a folder per page with its `_routes.mts`), with rooted's four CSS layers: `index.tokens.css`, `index.theme.css`, the shell's stylesheet and one per component. Its Vite config is a plain one with rooted's CSS loader and route discovery, not `rootedManifest`: the PWA, SEO and pre-rendering that brings are for public sites.
