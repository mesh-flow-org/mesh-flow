import { test } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished } from 'vitest'
import { oneAtATime } from '../src/run/one-at-a-time.mts'

describe('oneAtATime', () => {
	test('runs calls with one key one after another, and calls with other keys side by side', async ({ abortSignal }) => {
		// Arrange
		const queue = oneAtATime()
		const events: string[] = []
		const { promise: firstHeld, resolve: releaseFirst } = Promise.withResolvers<undefined>()

		// Act
		const first = queue('folder', abortSignal, async () => {
			events.push('first started')
			await firstHeld
			events.push('first ended')
		})
		const second = queue('folder', abortSignal, () => {
			events.push('second started')
			return Promise.resolve()
		})
		const other = queue('other folder', abortSignal, () => {
			events.push('other started')
			return Promise.resolve()
		})
		await other
		releaseFirst(undefined)
		await Promise.all([first, second])

		// Assert
		expect(events).toEqual(['first started', 'other started', 'first ended', 'second started'])
	})

	test('rejects a call whose signal aborts while it waits, and never runs it', async ({ abortSignal }) => {
		// Arrange
		const queue = oneAtATime()
		const { promise: firstHeld, resolve: releaseFirst } = Promise.withResolvers<undefined>()
		const first = queue('folder', abortSignal, () => firstHeld)
		onTestFinished(async () => {
			releaseFirst(undefined)
			await first
		})
		const controller = new AbortController()
		let ran = false

		// Act
		const waiting = queue('folder', controller.signal, () => {
			ran = true
			return Promise.resolve()
		})
		controller.abort(new Error('The run stopped.'))

		// Assert
		await expect(waiting).rejects.toThrow('The run stopped.')
		expect(ran).toBe(false)
	})
})
