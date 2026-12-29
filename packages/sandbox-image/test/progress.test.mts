import { createReadStream, createWriteStream } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { duration, sleep } from '@mesh-flow/duration'
import { neverSettles, settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { countedBytes, followFileGrowth, followTask, type Progress } from '../src/progress.mts'

const promptly = duration.of('2s')

/** A listener that keeps what it hears. */
function recording(): { readonly updates: Progress[]; readonly progress: (update: Progress) => void } {
	const updates: Progress[] = []
	return {
		updates,
		progress: (update) => {
			updates.push(update)
		},
	}
}

describe('followFileGrowth', () => {
	test('reports the file as it grows, and its size once the work is done', async ({ abortSignal }) => {
		// Arrange
		const file = path.join(await temporaryDirectory(), 'layer.tar')
		const { updates, progress } = recording()
		const work = (async () => {
			await writeFile(file, Buffer.alloc(100))
			await sleep(duration.of('700ms'), abortSignal)
			await writeFile(file, Buffer.alloc(300))
			return 'packed'
		})()

		// Act
		const result = await followFileGrowth({ file, task: 'Packing', totalBytes: 300, work, progress, abortSignal })

		// Assert
		expect(result).toBe('packed')
		expect(updates[0]).toEqual({ task: 'Packing', doneBytes: 0, totalBytes: 300, state: 'running' })
		expect(updates).toContainEqual({ task: 'Packing', doneBytes: 100, totalBytes: 300, state: 'running' })
		expect(updates.at(-1)).toEqual({ task: 'Packing', doneBytes: 300, state: 'done' })
	})

	test('reports a work that fails as failed, and rejects as it does', async ({ abortSignal }) => {
		// Arrange
		const file = path.join(await temporaryDirectory(), 'layer.tar')
		const { updates, progress } = recording()

		// Act
		const following = followFileGrowth({ file, task: 'Packing', work: Promise.reject(new Error('tar failed')), progress, abortSignal })

		// Assert
		await expect(following).rejects.toThrow('tar failed')
		expect(updates.at(-1)).toEqual({ task: 'Packing', doneBytes: 0, state: 'failed' })
	})

	test('stops when its abort signal aborts, also when the work never settles', async () => {
		// Arrange
		const file = path.join(await temporaryDirectory(), 'layer.tar')
		const { updates, progress } = recording()
		const controller = new AbortController()
		const following = followFileGrowth({ file, task: 'Packing', work: neverSettles(), progress, abortSignal: controller.signal })

		// Act
		controller.abort(new Error('Shutting down.'))

		// Assert
		await expect(settlesWithin(following, promptly)).rejects.toThrow('Shutting down.')
		expect(updates.at(-1)?.state).toBe('failed')
	})
})

describe('followTask', () => {
	test('reports the task as it starts and once it is done', async ({ abortSignal }) => {
		// Arrange
		const { updates, progress } = recording()

		// Act
		const result = await followTask({ task: 'Importing', work: Promise.resolve(42), progress, abortSignal })

		// Assert
		expect(result).toBe(42)
		expect(updates.map(({ state }) => state)).toEqual(['running', 'done'])
	})

	test('stops when its abort signal aborts, also when the work never settles', async () => {
		// Arrange
		const { updates, progress } = recording()
		const controller = new AbortController()
		const following = followTask({ task: 'Importing', work: neverSettles(), progress, abortSignal: controller.signal })

		// Act
		controller.abort(new Error('Shutting down.'))

		// Assert
		await expect(settlesWithin(following, promptly)).rejects.toThrow('Shutting down.')
		expect(updates.map(({ state }) => state)).toEqual(['running', 'failed'])
	})
})

describe('countedBytes', () => {
	test('passes on what flows through it, and reports the bytes once the stream ends', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		const source = path.join(directory, 'source')
		const copy = path.join(directory, 'copy')
		await writeFile(source, Buffer.alloc(200_000, 1))
		const { updates, progress } = recording()

		// Act
		await pipeline(createReadStream(source), countedBytes({ task: 'Copying', totalBytes: 200_000, progress }), createWriteStream(copy), {
			signal: abortSignal,
		})

		// Assert
		expect(updates[0]).toEqual({ task: 'Copying', doneBytes: 0, totalBytes: 200_000, state: 'running' })
		expect(updates.at(-1)).toEqual({ task: 'Copying', doneBytes: 200_000, state: 'done' })
	})

	test('reports the task as failed when the pipeline stops before the end', async () => {
		// Arrange
		const directory = await temporaryDirectory()
		const source = path.join(directory, 'source')
		await writeFile(source, Buffer.alloc(200_000, 1))
		const { updates, progress } = recording()
		const controller = new AbortController()
		controller.abort(new Error('Shutting down.'))

		// Act
		const copying = pipeline(
			createReadStream(source),
			countedBytes({ task: 'Copying', progress }),
			createWriteStream(path.join(directory, 'copy')),
			{
				signal: controller.signal,
			},
		)

		// Assert
		await expect(copying).rejects.toThrow()
		expect(updates.at(-1)?.state).toBe('failed')
	})
})
