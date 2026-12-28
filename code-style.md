# Code style

How code in this repository is written. Formatting is enforced by tooling; the rest is checked in review.

A rule here holds for all the code, old code included: when a rule changes, the code changes with it in the same pull request, so there is no older code to copy from. Code that breaks a rule is a bug in that code, not a precedent. Where a rule can be linted, it is.

## Formatting

- Tabs, no semicolons, single quotes. `pnpm format` (oxfmt, `.oxfmtrc.json`) applies it, and `pnpm format:check` is what a pull request has to pass. Markdown is not formatted.
- TypeScript, strict. `pnpm lint` (type-aware oxlint, `.oxlintrc.json`) has to pass without warnings. A rule is only disabled on one line, with the reason next to it.
- Sources are `.mts` files, and relative imports name the `.mts` file.
- Imports are sorted: packages first, then `../`, then `./`, alphabetically within each.

## Files

- One concept per file, named after it. No section banner comments to group code inside a file: split it instead.
- A package's public entry points are `src/_module/<name>.mts`.
- Every package has a `README.md` that says what it's for and shows the average use in code samples that stand on their own, in this style.

## Names

- **`abortSignal`, not `signal`**, for an `AbortSignal`, in every name of ours: variables, parameters, functions, types, destructured, imported and exported names, catch and type parameters, index and mapped-type keys (`[key: string]`, `[key in Keys]`), tuple labels, members of our types, classes and enums (private ones too), methods and accessors of object literals (`close() {}`, `get value()`, not plain keys) and file names, and as a part of a longer name (`runAbortSignal`, `timeoutAbortSignal()`, `home-command-abort-signal.mts`). A process signal such as `SIGTERM` is a `processSignal`, and anything else that isn't one of the two gets a word of its own (`loopEndNotices`). Only a platform or package API's own option or export is called `signal` (`import { signal }` of a package's export stays as it is): pass ours as `signal: abortSignal` (`fetch`, `readFile`, an SDK call), destructure it as `{ signal: abortSignal }`, and type a stand-in for it with that package's own type. `pnpm lint` checks it with `mesh-flow/abort-signal-name` (`scripts/lint/`).
- Names say what a value is. A unit goes in the name of a number: `memoryMb`, `maxOutputBytes`.
- **No single letters and no abbreviations** in names of our own, type parameters included: `context`, not `c`; `Result`, not `T`; `commandArguments`, not `args`; `IssueReference`, not `IssueRef`. `pnpm lint` checks it (`id-length`, and unicorn's `name-replacements`). Names that come from somewhere else stay as they are, such as `searchParams`, `process.env` or a field of another package's type; an abbreviation of our own only once the maintainer approved it, and added to the rule's `allowList` when the rule flags it. Approved so far, none of which the rule flags: `app`, `config`, `id`, and a unit in a number's name, such as `memoryMb` or `costUsd`. `_` is fine for a parameter that isn't used, and `pocs/` isn't checked. Property names aren't linted, except a member of ours with `signal` in it (above), because most of the short ones come from other APIs, such as octokit's `ref` and `repo`; ours follow the rule anyway.
- **Time is a `Duration`** (`@mesh-flow/duration`), never a number with a unit in its name: `const lookEvery = duration.of('30s')`, not `lookEveryMs`. Waits, timeouts, intervals and limits take one. A number of milliseconds or seconds exists only where it's handed to an API that takes one (`setTimeout(retry, lookEvery.to('ms'))`, a service's `expiresIn`), or in a script that runs on its own without the workspace's packages, with a comment that says so, and the unit in the name (`timeoutMs`). Write durations as literal text, so a typo fails at compile time, and compare moments with `after`, `before` and `between` rather than adding up milliseconds.
- No magic values: name a number or string that means something, with a doc comment when the name alone doesn't say why.
- One meaning per verb within a file.

## Shape

- Prefer functions, modules and data (types, zod schemas, records) over classes. A class is fine internally when it owns a lifetime, private state or a resource, as long as the interface a user sees reads as functions: factories, functions that take inputs and return values or promises, no inheritance and nothing the caller has to mutate. Error classes are the exception.
- Simple, readable code first. Prefer a mature, well-maintained package over writing our own.
- Every async seam takes a required `AbortSignal`, and aborting it settles the work promptly.
- A UI component tells whoever shows it what happened through an `on` option, as an element's `on` does: `create(CredentialForm, { on: { completed() { … } } })`, not a `done` or `onDone` callback. Events are past tense (`completed`, `closed`). A component takes its abort signal from the mount context as `signal: abortSignal`.

## Docs

- Doc comments on exported members and on anything that isn't obvious: what it does and why, in plain sentences.
- No em dashes.

## Tests

- vitest, in Arrange / Act / Assert form, with the three comments.
- Cleanup through `onTestFinished`, so a failing assertion leaves nothing running.
- A test's abort signal is the `abortSignal` fixture of the `test` in `@mesh-flow/test-support`, aborted after the test's `onTestFinished` cleanups, so work a test leaves running stops too: `test('…', async ({ abortSignal }) => …)`. A module-level `new AbortController().signal` is for helpers outside a test.
- A shutdown test awaits the work through `settlesWithin(work, promptly)`, which fails on its own line when the work hangs, not through `Date.now()` arithmetic. Work that hangs is `neverSettles()`.
- Temporary directories come from `temporaryDirectory()` in `@mesh-flow/test-support`, not from `mkdtemp`. They live in one root per test run, in a folder per test file, and the root goes when the run ends, so tests don't remove them.
- Setup that tests share without arguments, above all an expensive one such as a browser, is a vitest fixture (`test.extend`), named in the test's signature: `async ({ browser }) => …`. It sets up and cleans up (`onCleanup`) in one place, instead of a `let` with `beforeAll` and `afterAll`. Setup that takes arguments per test stays a plain function that cleans up through `onTestFinished`, such as `openUi(browser, options)`.
- A fixture lives in the test file that uses it, or in the package's `test/support/` once a second file does.
- A fixture with `scope: 'file'` starts in the first test that uses it, inside that test's timeout. When starting it is slow, start it in `test.beforeAll(({ browser }) => …)`, as `packages/ui/test/browser.spec.mts` does.
- Fixtures in the signature are part of Arrange. The `// Arrange` comment stays for what the test still sets up itself.
- A bug fix comes with a test that fails without the fix.
