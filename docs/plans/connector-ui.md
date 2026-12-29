# Plan: connector UI in the run view

Status: agreed and built 2026-12-28, for [issue #89](https://github.com/mesh-flow-org/mesh-flow/issues/89).
Replaces the UI plan's earlier "Connectors don't ship UI" ([ui.md](ui.md), section 4, now updated).

## Goal

A first-party connector (`@mesh-flow/*`) can render its own tool calls in the run view. The generic
bar (title, status, Input/Result) stays, and is what shows whenever the connector's view can't:
no view, data it doesn't accept, a view that throws, a failed call, a rooted version it wasn't
built for.

Done when:

- `jiraIssue` called from code (what `jira.collect` runs) renders as a Jira card: key, type,
  status, priority, summary, assignee and labels, always shown in full. The whole card is one link
  that opens the issue in Jira in a new tab.
- An event whose data fails the view's schema, and a view that throws, both show the generic bar
  (tested).
- A connector without a `./ui` export behaves exactly as today.
- `ui.md` and `decisions.md` record the changed position.

## Why it looks like this

- **The event's result is text, cut at 4000 characters** (`callOutcome` in core), for reading,
  not parsing. A Jira issue with a description and comments goes past that, so a view can't parse
  it. The tool hands its view the few fields it needs instead, as structured data on the event
  (section 1).
- **Views are keyed by tool name.** `jira.collect` is a plain function around the `jiraIssue`
  host tool stub, and the bar is that stub's call.
- **A card, not the story.** The card is thin, so it shows in full; the details are one click away
  in Jira. Not a light box: Jira Cloud refuses to be framed outside Atlassian (not checked from
  here: the sandbox can't reach Atlassian), and the page's CSP would need a `frame-src` per site.
- **rooted external, shared through an import map.** The view is an ordinary rooted component,
  mounted by the UI's own `create()`, so it has to be the UI's copy of rooted. The import map only
  names the UI's own modules, never a connector, so it is static and written into `index.html` at
  build time, its hash added to the CSP's `script-src`.
- **CSS as one style element per view, not rooted's `cssLoader`.** `cssLoader` is a Vite
  plugin (it needs `configResolved` and writes `config.base` into each stylesheet's `href`), so
  tsdown can't run it. The CSP already allows inline styles (`style-src 'unsafe-inline'`), which
  covers a style element. The connector keeps its CSS in a `.css` file, imported as a string with
  `?inline` (tsdown's own CSS plugin, `@tsdown/css`), and its rules sit under one root class. Not
  StyleX: a second styling system for one card, and it expects the app to compile libraries'
  styles, while the UI is prebuilt.

## What gets built

### 1. Data for views (core)

A tool may give `display(input, output)`, next to `describe`, which returns a small JSON value for
its view. It lands on the call's `-succeeded` event as `display`, next to `result` and `title`.

- Its JSON is capped (4000 characters, the same as `result`); past that it is left out and the event
  says so, never cut, since a view parses it.
- Like `describe`: when it throws, the field is left out and the call still succeeds.
- `hostToolStub` takes it from the host tool definition, as it takes `describe`. It runs in the
  sandbox on the checked output, so the host side doesn't change.
- Without `display`, nothing changes. Calls from agents get it too (their chips).

For `jiraIssue`, `display` returns `{ key, type, status, statusCategory, priority, summary, assignee,
labels, url }`, all in its output. `statusCategory` (to do, in progress, done) is new there: Jira
colours a status by it, and a site names its statuses itself.

### 2. The contract (`@mesh-flow/ui/connector`)

A new subpath of `@mesh-flow/ui`, a dev dependency of a connector:

```ts
import { connectorUi } from '@mesh-flow/ui/connector'
import styles from './issue-card.css?inline'
import { IssueCard } from './issue-card.mts'
import { ShownIssue } from './shown-issue.mts'

export const ui = connectorUi({
	jiraIssue: {
		display: ShownIssue,
		styles,
		view: IssueCard,
	},
})
```

- A key is a tool's name, as its events record it in `tool`. A connector can have a view per tool;
  this step builds only `jiraIssue`'s. A connector test checks every key is one of its host tools'
  names, so a renamed tool fails there and not silently in the run view.
- `display` is a zod schema for the event's `display`. `view` is a rooted component that gets
  `{ display }`, checked, and takes the place of the whole bar, at full width. The UI only adds the
  call's title (its `describe` line) and time above it.
- `styles` is the view's CSS as a string; the UI adds each one once, however many cards show. Its
  rules sit under one root class named after the connector and the view, and the classes inside it
  get names of their own too, since the page's `.title` would reach into the card
  (`.atlassian-issue-card { .issue-title { … } }`). That is CSS nesting, which the UI's minimum
  browsers support; not `@scope`, which Firefox only added after the UI's minimum of 119.
- `connectorUi` checks the shape and returns it frozen; it is small and bundled into the
  connector's `ui.mjs`.
- Tool calls only, from code (bars) and from agents (chips). Nothing else in the run view.

### 3. The connector package (`./ui`)

- Source in `src/_module/ui.mts`, one more tsdown entry, built for the browser (`platform:
  'browser'`, its own config entry) into `dist/ui.mjs`.
- What it shares with the UI is external: `@rooted/components`, a peer dependency pinned to
  the UI's exact version and optional, since only the UI needs it, and `zod`, the dependency the
  connector has already. Both resolve through the UI's import map. Any other dependency a view
  needs is bundled into `ui.mjs`, since the import map only knows the UI's own modules.
- `package.json` gets a `./ui` export.
- The view writes data with `textContent` only, never HTML: events are written in the sandbox and
  can carry injected text. The Jira card is one `<a target="_blank" rel="noopener noreferrer">`
  around the whole card, with its `href` checked to be `https:` before it's set; without a valid
  URL the card renders as plain content.

### 4. The UI (server and page)

Server (`@mesh-flow/ui/server`):

- Resolves `<package>/ui` for each connector in `connectors.json`, from where it runs, as the engine
  resolves `<package>/host`. No engine change: this works without a running engine, like the other
  settings.
- Checks the ranges the package declares for `@rooted/*` and `zod`, as dependencies or peers,
  against the UI's own versions. A mismatch leaves that connector's views off, and the page logs
  why.
- `GET /api/connector-ui` lists each connector that ships views: its package and module URL, or the
  problem that keeps them off.
- Serves each `ui.mjs` under `/connector-ui/<package>/`, behind the same access middleware as `/api`.

Page:

- The Vite build has an entry for each package it shares (`@rooted/components`, `@rooted/store` and
  `zod`) next to the page's own, so the page and those entries use the same copies. The static
  import map points the bare names at the entries' files.
- When the first run is opened the page reads `/api/connector-ui` and imports each module. A failed
  import, a module that isn't a `connectorUi`, or two connectors claiming one tool name: logged and
  skipped (for a claimed name, neither is used). What didn't load is tried again when the next run
  is opened. Each view's `styles` goes into one style element in the head, once.
- `Call` keeps its tool name and `display`. `StepBar` renders the view instead of the bar when the
  tool has one and `display` passes its schema, inside a `try`; otherwise, or when it throws,
  today's bar. rooted catches what a mount throws, so the UI runs the view's mount itself to see
  it. A failed call always gets the generic bar, so a view never hides an error. A view has no
  frame around it and nothing to open or close: only the call's title and time show above it, as
  plain text.

### 5. Atlassian

`ShownIssue`, `display` on `getIssue`, and `IssueCard`, with its CSS in the look of Jira's own
cards, light and dark: spacing from the UI's tokens through `var(--…)`, Jira's colours and corners
its own. The first and only view in this step.

## Not in this step

- Third-party connector UIs. If ever: a sandboxed iframe, not same-origin, data over
  `postMessage`.
- Views for anything but tool calls (waits, polls, groups, agents).
- Views for the other connectors (GitHub, GitLab, Confluence). Each is a follow-up.
- Hot reload of a connector view under `mesh-flow dev --ui`: a rebuild of the connector and a page
  reload.

## Tests

- Core: `display` lands on the event; over the cap it is left out and marked; a throwing `display`
  leaves the call succeeded. No abort case: `display` is synchronous.
- UI server: a connector with `./ui` is listed and served; without it, not listed; a rooted
  version mismatch is listed with its problem and not served; the served file needs the access cookie.
- Page (which calls get a view in `test/app/connector-views.test.mts`, what shows in the browser
  test): view renders for a valid `display`; generic bar for a `display` failing the schema, for a
  throwing view, for a failed call, and for a tool without a view; styles added once for two cards.
- The built page: the import map's hash is in the CSP (a browser test that loads a fixture
  connector view without a CSP error).
- Atlassian: `display` on a full issue picks the fields and stays under the cap; a non-`https:` URL
  renders the card without a link.
- One Playwright test and screenshot of the built Jira card, next to the existing UI ones.

## Delivery

A stack, each PR on the previous branch:

1. **core:** `display` on the event.
2. **ui:** `@mesh-flow/ui/connector`, the shared packages' entries and import map with its CSP hash,
   serving and listing connector views, `StepBar` with the fallback. Tested with a fixture
   connector.
3. **atlassian:** `./ui` with `IssueCard`; `ui.md` and `decisions.md` updated.

## Open question

**Peer pins.** rooted is in beta, so a connector's view pins the UI's exact rooted version, and a
rooted bump means a release of every connector with a view. Through alpha all `@mesh-flow/*`
packages are updated together anyway, so this costs little now. Revisit before 1.0.
