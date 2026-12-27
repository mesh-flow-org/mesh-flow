# @mesh-flow/test-support

Helpers the repository's own tests share. Private: it's never published, and only packages in this
repository use it, as a dev dependency.

## Temporary directories

`temporaryDirectory()` gives the running test a fresh, empty directory. All directories of one test
run sit in one root, in a folder per test file, and the whole root goes when the run ends. Nothing
is removed per test, so a failed test's files are still there to look at during the run.

The root comes from the global setup, so a package that uses `temporaryDirectory()` adds it to its
`vitest.config.mts`:

```ts
export default defineConfig({
	test: {
		include: ['test/**/*.{test,spec}.mts'],
		globalSetup: ['@mesh-flow/test-support/global-setup'],
	},
})
```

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
