import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { duration } from '@mesh-flow/duration'
import { neverSettles, settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import type { BuildSandbox } from '../../src/image-build/build-from-dockerfile.mts'
import { rootfsBytes } from '../../src/image-build/rootfs-bytes.mts'

const execFileAsync = promisify(execFile)
const promptly = duration.of('2s')

/** A build sandbox whose commands write `output`, or fail with `failure`. */
function answering(answer: { readonly output?: string; readonly failure?: Error }): Pick<BuildSandbox, 'run'> {
	return {
		run: async () => {
			if (answer.failure !== undefined) throw answer.failure
			return { output: answer.output ?? '' }
		},
	}
}

describe('rootfsBytes', () => {
	test('takes the bytes GNU du counts', async ({ abortSignal }) => {
		// Act
		const size = await rootfsBytes(answering({ output: 'bytes 123456\n' }), [], abortSignal)

		// Assert
		expect(size).toBe(123_456)
	})

	test("takes the KiB of a du that can't count bytes, such as BusyBox's", async ({ abortSignal }) => {
		// Act
		const size = await rootfsBytes(answering({ output: 'kibibytes 2\n' }), [], abortSignal)

		// Assert
		expect(size).toBe(2048)
	})

	test('says nothing when the image has no du, the command fails, or it counts nothing', async ({ abortSignal }) => {
		// Act
		const sizes = await Promise.all([
			rootfsBytes(answering({ output: '' }), [], abortSignal),
			rootfsBytes(answering({ output: 'bytes 0\n' }), [], abortSignal),
			rootfsBytes(answering({ failure: new Error('it exited with 127') }), [], abortSignal),
		])

		// Assert
		expect(sizes).toEqual([undefined, undefined, undefined])
	})

	// A build sandbox is Linux, and the script's paths are POSIX ones.
	test.skipIf(process.platform === 'win32')(
		'counts the top-level entries of a real root filesystem but the ones packing leaves out',
		async ({ abortSignal }) => {
			// Arrange
			const root = await temporaryDirectory()
			await mkdir(path.join(root, 'kept'))
			await writeFile(path.join(root, 'kept', 'file'), Buffer.alloc(10_000))
			await mkdir(path.join(root, 'left-out'))
			await writeFile(path.join(root, 'left-out', 'file'), Buffer.alloc(50_000))
			const inRoot: Pick<BuildSandbox, 'run'> = {
				// The script names entries from `/`, so it runs on a copy that names them from `root`.
				run: async ({ command }) => {
					const [shellPath = 'sh', flag = '-c', script = '', ...scriptArguments] = command
					const rooted = script.replaceAll('/* /.[!.]* /..?*', `${root}/* ${root}/.[!.]* ${root}/..?*`)
					const { stdout } = await execFileAsync(shellPath, [flag, rooted, ...scriptArguments], { signal: abortSignal })
					return { output: stdout }
				},
			}

			// Act
			const size = await rootfsBytes(inRoot, [path.join(root, 'left-out')], abortSignal)

			// Assert
			expect(size).toBeGreaterThanOrEqual(10_000)
			expect(size).toBeLessThan(50_000)
		},
	)

	test('stops when its abort signal aborts, also when the run never settles', async () => {
		// Arrange
		const controller = new AbortController()
		const hanging: Pick<BuildSandbox, 'run'> = { run: () => neverSettles() }
		const counting = rootfsBytes(hanging, [], controller.signal)

		// Act
		controller.abort(new Error('Shutting down.'))

		// Assert
		await expect(settlesWithin(counting, promptly)).rejects.toThrow('Shutting down.')
	})
})
