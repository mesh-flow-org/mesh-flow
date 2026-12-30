# @mesh-flow/test-support

Helpers the repository's own tests share. Private: it's never published, and only packages in this
repository use it, as a dev dependency.

## Temporary directories

`temporaryDirectory()` gives the running test a fresh, empty directory. All directories of one test
run sit in one root, in a folder per test file, and the whole root goes when the run ends. Nothing
is removed per test, so a failed test's files are still there to look at during the run.

The root comes from the global setup, which the shared vitest config below adds.

And in a test:

```ts
import { temporaryDirectory } from '@mesh-flow/test-support'

test('keeps the run after a restart', async () => {
	// Arrange
	const home = await temporaryDirectory()
	const engine = await openEngine({
		home,
		abortSignal,
	})
	…
})
```

## Abort signals

The `test` from this package has an `abortSignal` fixture: a signal for the test's work, aborted
once the test and its `onTestFinished` cleanups are done.

```ts
import { temporaryDirectory, test } from '@mesh-flow/test-support'

test('lists the runs', async ({ abortSignal }) => {
	// Arrange
	const engine = await openEngine({
		home: await temporaryDirectory(),
		abortSignal,
	})
	…
})
```

## Work that hangs, and work that has to settle

`neverSettles()` stands in for work that hangs. `settlesWithin(work, limit)` gives what `work` settles
to, or fails as soon as `limit` passes, so a shutdown that hangs fails on its own line:

```ts
import { neverSettles, settlesWithin } from '@mesh-flow/test-support'

test('settles promptly while a tool never settles', async () => {
	// Arrange
	const stuck = tool('stuck', {
		input: z.object({}),
		action: () => neverSettles(),
	})
	…

	// Act
	run.controller.abort(new Error('stop'))
	const outcome = await settlesWithin(run.outcome, promptly)

	// Assert
	expect(outcome.status).toBe('failed')
})
```

## A scripted model

`@mesh-flow/test-support/scripted-model` has a model that answers from a script, one step per model
turn, and keeps what it was sent: `scriptedModel(steps)`, with steps such as `callsTool(name)`,
`says(text)`, `slowly(time, message)` and `neverAnswers`.

```ts
import { callsTool, scriptedModel } from '@mesh-flow/test-support/scripted-model'

const model = scriptedModel([callsTool('succeed', { answer: 42 })])
const helper = agent({
	model: model.id,
})
```

## A local git remote

`@mesh-flow/test-support/local-remote` has `localRemote()`: a bare repository with one commit on
`main`, standing in for a forge's git side, and `git(cwd, ...arguments)` to run git the way the
tests compare files.

For a login that's refused, `refusingRemote()` is the URL of a server that answers every request
with 401, and `neverAnsweringProgram()` the path of a script that never answers, to point
`GIT_ASKPASS` or a credential helper at:

```ts
import { test } from '@mesh-flow/test-support'
import { neverAnsweringProgram, refusingRemote } from '@mesh-flow/test-support/local-remote'
import { vi } from 'vitest'

test('fails at once when the login is refused', async ({ abortSignal }) => {
	// Arrange
	vi.stubEnv('GIT_ASKPASS', await neverAnsweringProgram())
	const remote = await refusingRemote()
	…
})
```

## The shared vitest config

`@mesh-flow/test-support/vitest-config` has `testConfig(options)`: tests in `test/`, the temporary
root, 30 second timeouts, and every `@mesh-flow/*` import resolved to its sources. A package's
`vitest.config.mts` only says what it does differently:

```ts
import { testConfig } from '@mesh-flow/test-support/vitest-config'
import { duration } from '../duration/src/_module/duration.mts'

export default testConfig({
	testTimeout: duration.of('1m'),
	test: {
		unstubEnvs: true,
	},
})
```

`@mesh-flow/duration` is imported by path there: vitest loads its config before the aliases apply.
