import { onTestFinished, test as baseTest } from 'vitest'

/**
 * vitest's `test`, with the fixtures the repository's tests share:
 * - `abortSignal`: a signal for the test's work, aborted once the test and its `onTestFinished`
 *   cleanups are done, so work a test leaves running stops then too.
 *
 * @example
 * test('lists the runs', async ({ abortSignal }) => {
 * 	// Arrange
 * 	const engine = await openEngine({
 * 		home: await temporaryDirectory(),
 * 		abortSignal,
 * 	})
 * 	…
 * })
 */
export const test = baseTest.extend('abortSignal', async ({}) => {
	const controller = new AbortController()
	// Not the fixture's own cleanup, which runs before the test's `onTestFinished` cleanups: those
	// still pass the signal to what they close. Registered first, this one runs after them.
	onTestFinished(() => {
		controller.abort(new Error('The test ended.'))
	})
	return controller.signal
})
