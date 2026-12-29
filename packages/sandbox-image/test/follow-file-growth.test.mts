import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { neverSettles, settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished, vi } from 'vitest'
import { followFileGrowth } from '../src/follow-file-growth.mts'
import { recordingProgress } from './support/recording-progress.mts'

const promptly = duration.of('2s')

/** How often `followFileGrowth` looks at the file. */
const lookEvery = duration.of('500ms')

describe('followFileGrowth', () => {
	test('reports the file as it grows, and its size once the work is done', async ({ abortSignal }) => {
		// Arrange
		// Only the looks are on a fake clock: `vi.waitFor` and the file system keep the real one.
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
		onTestFinished(() => {
			vi.useRealTimers()
		})
		const file = path.join(await temporaryDirectory(), 'layer.tar')
		const { updates, progress } = recordingProgress()
		const { promise: work, resolve: finish } = Promise.withResolvers<string>()
		const following = followFileGrowth({ file, task: 'Packing', totalBytes: 300, work, progress, abortSignal })

		// Act
		await writeFile(file, Buffer.alloc(100))
		vi.advanceTimersByTime(lookEvery.to('ms'))
		await vi.waitFor(() => {
			expect(updates).toContainEqual({ task: 'Packing', doneBytes: 100, totalBytes: 300, state: 'running' })
		})
		await writeFile(file, Buffer.alloc(300))
		finish('packed')

		// Assert
		expect(await following).toBe('packed')
		expect(updates[0]).toEqual({ task: 'Packing', doneBytes: 0, totalBytes: 300, state: 'running' })
		expect(updates.at(-1)).toEqual({ task: 'Packing', doneBytes: 300, state: 'done' })
	})

	test('reports a work that fails as failed, and rejects as it does', async ({ abortSignal }) => {
		// Arrange
		const file = path.join(await temporaryDirectory(), 'layer.tar')
		const { updates, progress } = recordingProgress()

		// Act
		const following = followFileGrowth({ file, task: 'Packing', work: Promise.reject(new Error('tar failed')), progress, abortSignal })

		// Assert
		await expect(following).rejects.toThrow('tar failed')
		expect(updates.at(-1)).toEqual({ task: 'Packing', doneBytes: 0, state: 'failed' })
	})

	test('stops when its abort signal aborts, also when the work never settles', async () => {
		// Arrange
		const file = path.join(await temporaryDirectory(), 'layer.tar')
		const { updates, progress } = recordingProgress()
		const controller = new AbortController()
		const following = followFileGrowth({ file, task: 'Packing', work: neverSettles(), progress, abortSignal: controller.signal })

		// Act
		controller.abort(new Error('Shutting down.'))

		// Assert
		await expect(settlesWithin(following, promptly)).rejects.toThrow('Shutting down.')
		expect(updates.at(-1)?.state).toBe('failed')
	})
})
