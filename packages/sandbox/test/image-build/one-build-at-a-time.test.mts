import { duration } from '@mesh-flow/duration'
import { settlesWithin, test } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished } from 'vitest'
import { BackendLifetime } from '../../src/backend-lifetime.mts'
import { oneBuildAtATime } from '../../src/image-build/one-build-at-a-time.mts'

/** How soon a caller that stops waiting has to be let go. */
const promptly = duration.of('2s')

/** How long a lifetime may take to close once its test is done. */
const closeTimeout = duration.of('5s')

/** A backend lifetime that closes when the test is done. */
function testLifetime(): BackendLifetime {
	const lifetime = new BackendLifetime()
	onTestFinished(() => lifetime.close(closeTimeout.toAbortSignal()))
	return lifetime
}

describe('oneBuildAtATime', () => {
	test('starts a build only once the one before it has settled, also when that one failed', async ({ abortSignal }) => {
		// Arrange
		const buildTurn = oneBuildAtATime(testLifetime())
		const { promise: firstHolds, reject: failFirst } = Promise.withResolvers<undefined>()
		onTestFinished(() => {
			failFirst(new Error('The test is done.'))
		})
		const { promise: firstStarted, resolve: markFirstStarted } = Promise.withResolvers<undefined>()
		const started: string[] = []

		// Act
		const first = buildTurn(abortSignal, async () => {
			started.push('first')
			markFirstStarted(undefined)
			await firstHolds
		})
		const second = buildTurn(abortSignal, () => {
			started.push('second')
			return Promise.resolve()
		})
		await firstStarted
		const startedWhileFirstRuns = [...started]
		failFirst(new Error('The first build failed.'))

		// Assert
		await expect(first).rejects.toThrow('The first build failed.')
		await second
		expect(startedWhileFirstRuns).toEqual(['first'])
		expect(started).toEqual(['first', 'second'])
	})

	test("lets a waiting caller go once it stops waiting, and doesn't start its build", async ({ abortSignal }) => {
		// Arrange
		const buildTurn = oneBuildAtATime(testLifetime())
		const { promise: firstHolds, resolve: finishFirst } = Promise.withResolvers<undefined>()
		onTestFinished(() => {
			finishFirst(undefined)
		})
		const first = buildTurn(abortSignal, () => firstHolds)
		const caller = new AbortController()
		let started = false

		// Act
		const waiting = buildTurn(caller.signal, () => {
			started = true
			return Promise.resolve()
		})
		caller.abort(new Error('Stopped waiting.'))

		// Assert
		await expect(settlesWithin(waiting, promptly)).rejects.toThrow('Stopped waiting.')
		finishFirst(undefined)
		await first
		expect(started).toBe(false)
	})
})
