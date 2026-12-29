import { createReadStream, createWriteStream } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { countedBytes } from '../src/counted-bytes.mts'
import { recordingProgress } from './support/recording-progress.mts'

describe('countedBytes', () => {
	test('passes on what flows through it, and reports the bytes once the stream ends', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		const source = path.join(directory, 'source')
		const copy = path.join(directory, 'copy')
		await writeFile(source, Buffer.alloc(200_000, 1))
		const { updates, progress } = recordingProgress()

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
		const { updates, progress } = recordingProgress()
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
