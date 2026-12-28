# Plan: connector UI in the run view

Status: proposed 2026-12-28, for [issue #89](https://github.com/mesh-flow-org/mesh-flow/issues/89).
Not agreed yet. Changes the UI plan's "Connectors don't ship UI" ([ui.md](ui.md), section 4).

## Goal

A first-party connector (`@mesh-flow/*`) can render its own tool calls in the run view. The generic
bar (title, status, Input/Result) stays, and is what shows whenever the connector's view can't:
no view, data it doesn't accept, a view that throws, a rooted version it wasn't built for.

Done when:

- `jiraIssue` called from code (what `jira.collect` runs) renders through the Atlassian
  connector's view: key, summary, status, type, labels, links and subtasks, and how many comments
  and attachments, with a link to the issue.
- An event whose data fails the view's schema, and a view that throws, both show the generic bar
  (tested).
- A connector without a `./ui` export behaves exactly as today.
- `ui.md` and `decisions.md` record the changed position.

## What the code showed (and changes against the issue)

The issue's wiring holds in outline. Four things in the code change the details:

1. **The result on the event is text, cut at 4000 characters** (`callOutcome` in core). A Jira
   issue with a description and comments goes past that, so its result doesn't parse as JSON and
   a schema check on it would fall back almost every time. The view needs its own small,
   structured data on the event (section 1).
2. **Tools are named `jiraIssue`, not `jira.collect`.** `collect` is a plain function around the
   `jiraIssue` host tool stub, and the bar is that stub's call. Views are keyed by tool name.
3. **rooted's `cssLoader` is a Vite plugin, not a rolldown one.** It needs `configResolved` and
   writes `config.base` into each stylesheet's `href`. Under tsdown there is no Vite config, so the
   connector's `./ui` is built with Vite in library mode, with its `base` set to the path the UI
   serves it on (section 3).
4. **The page's CSP is `script-src 'self'`.** An inline import map is blocked unless its hash is
   in the policy. The map only ever names the UI's own shared modules, never a connector, so it is
   static: written into `index.html` at build time, its hash added to `script-src` (section 4).

## What gets built

### 1. Data for views (core)

A tool may give `show(input, output)`, next to `describe`, which returns a small JSON value for
the run view. It lands on the call's `-succeeded` event as `shown`, next to `result` and `title`.

- Its JSON is capped (4000 characters, the same as `result`); past that it is left out and the event
  says so, never cut, since a view parses it.
- Like `describe`: when it throws, the field is left out and the call still succeeds.
- `hostToolStub` takes it from the host tool definition, as it takes `describe`. It runs in the
  sandbox on the checked output, so the host side doesn't change.
- Without `show`, nothing changes. Calls from agents get it too (their chips).

For `jiraIssue`, `show` picks the fields above and drops description, comment bodies and
attachment bytes.

### 2. The contract (`@mesh-flow/ui/connector`)

A new subpath of `@mesh-flow/ui`, a dev dependency of a connector:

```ts
import { connectorUi } from '@mesh-flow/ui/connector'
import { IssueView } from './issue-view.mts'
import { ShownIssue } from './shown-issue.mts'

export const ui = connectorUi({
	tools: {
		jiraIssue: {
			shown: ShownIssue,
			view: IssueView,
		},
	},
})
```

- `shown` is a zod schema for the event's `shown`. `view` is a rooted component that gets
  `{ input, shown }` (both checked) and renders the bar's body. The header and status stay the
  UI's.
- `connectorUi` checks the shape and returns it frozen; it is small and bundled into the
  connector's `ui.mjs`.
- Tool calls only, from code (bars) and from agents (chips). Nothing else in the run view.

### 3. The connector package (`./ui`)

- Source in `src/_module/ui.mts`, built by a second Vite config in library mode into `dist/ui/`:
  `ui.mjs` plus its CSS. `base` is `/connector-ui/<package>/`, the path the UI serves it on.
- `@rooted/*` and `zod` are external, and peer dependencies pinned to the UI's exact versions.
- `package.json` gets a `./ui` export with `browser`/`import` pointing at `dist/ui/ui.mjs`.
  tsdown keeps building the node entries as today; `build` runs both.
- The view writes data with `textContent` only, never HTML: events are written in the sandbox and
  can carry injected text.

### 4. The UI (server and page)

Server (`@mesh-flow/ui/server`):

- Resolves `<package>/ui` for each connector in `connectors.json`, from where it runs, as the engine
  resolves `<package>/host`. No engine change: this works without a running engine, like the other
  settings.
- Checks the package's peer ranges for `@rooted/*` and `zod` against the UI's own versions. A
  mismatch leaves that connector's view off and logs why.
- `GET /api/connector-ui` lists the views it can serve: package and module URL.
- Serves `dist/ui/` under `/connector-ui/<package>/`, behind the same access middleware as `/api`.

Page:

- The Vite build marks `@rooted/*` and `zod` external for the app and builds them once into
  `vendor/`, with stable names. The static import map points the bare names at those files, so the
  app and every connector view share one rooted and one zod.
- At startup the page reads `/api/connector-ui` and imports each module. A failed import, a module
  that isn't a `connectorUi`, or two connectors claiming one tool name: logged and skipped (for a
  claimed name, neither is used).
- `Call` keeps its tool name and `shown`. `StepBar` renders the view as the body when the tool has
  one and `shown` passes its schema, inside a `try`; otherwise, or when it throws, today's
  Input/Result. A view never hides the error of a failed call: failed calls always get the generic
  body.

### 5. Atlassian

`ShownIssue`, `show` on `getIssue`, and `IssueView` with its CSS in the wireframe look. The first and
only view in this step.

## Not in this step

- Third-party connector UIs. If ever: a sandboxed iframe, not same-origin, data over
  `postMessage`.
- Views for anything but tool calls (waits, polls, groups, agents).
- Views for the other connectors (GitHub, GitLab, Confluence). Each is a follow-up.
- A hot-reload story for a connector view under `mesh-flow dev --ui`: a rebuild of the connector and
  a page reload.

## Tests

- Core: `show` lands as `shown`; over the cap it is left out and marked; a throwing `show` leaves
  the call succeeded. Abort while `show` never settles is not a case: `show` is synchronous.
- UI server: a connector with `./ui` is listed and served; without it, not listed; a rooted
  version mismatch is not listed; the served files need the access cookie.
- Page (vitest + DOM, like `run-steps.test`): view renders for valid `shown`; generic body for
  `shown` failing the schema, for a throwing view, for a failed call, and for a tool without a
  view.
- Atlassian: `show` on a full issue picks the fields and stays under the cap.
- One Playwright screenshot of the Jira bar, next to the existing UI screenshots.

## Delivery

A stack, each PR on the previous branch:

1. **core:** `show` and the `shown` field.
2. **ui:** `@mesh-flow/ui/connector`, the shared vendor chunks and import map with its CSP hash,
   serving and listing connector views, `StepBar` with the fallback. Tested with a fixture
   connector.
3. **atlassian:** `./ui` with `IssueView`; `ui.md` and `decisions.md` updated.

## Open questions

1. **`show` in core vs. parsing `result`.** Raising the cut or keeping full results would also feed
   a view, but puts whole issues (and attachment sizes) into the event store. `show` keeps events
   small. Recommended: `show`.
2. **Peer pins.** rooted is in beta, so the connector pins the UI's exact rooted version. Every
   rooted bump then means a release of every connector with a view. Acceptable through alpha?
3. **The name `show`.** Next to `describe`, it says what it is for. Alternatives: `summary`,
   `viewData`.
