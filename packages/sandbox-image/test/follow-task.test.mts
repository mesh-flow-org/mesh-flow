import { duration } from '@mesh-flow/duration'
import { neverSettles, settlesWithin, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { followTask } from '../src/follow-task.mts'
import { recordingProgress } from './support/recording-progress.mts'

const promptly = duration.of('2s')

describe('followTask', () => {
	test('reports the task as it starts and once it is done', async ({ abortSignal }) => {
		// Arrange
		const { updates, progress } = recordingProgress()

		// Act
		const result = await followTask({ task: 'Importing', work: Promise.resolve(42), progress, abortSignal })

		// Assert
		expect(result).toBe(42)
		expect(updates.map(({ state }) => state)).toEqual(['running', 'done'])
	})

	test('stops when its abort signal aborts, also when the work never settles', async () => {
		// Arrange
		const { updates, progress } = recordingProgress()
		const controller = new AbortController()
		const following = followTask({ task: 'Importing', work: neverSettles(), progress, abortSignal: controller.signal })

		// Act
		controller.abort(new Error('Shutting down.'))

		// Assert
		await expect(settlesWithin(following, promptly)).rejects.toThrow('Shutting down.')
		expect(updates.map(({ state }) => state)).toEqual(['running', 'failed'])
	})
})
