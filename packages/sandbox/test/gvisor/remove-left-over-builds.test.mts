import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect, vi } from 'vitest'
import { removeLeftOverBuilds } from '../../src/gvisor/build-image.mts'
import { Layout } from '../../src/gvisor/layout.mts'

describe('removeLeftOverBuilds', () => {
	test("reports a build it can't remove, and goes on, so that one doesn't stop every later build", async ({ abortSignal }) => {
		// Arrange
		const layout = new Layout(await temporaryDirectory())
		await mkdir(path.join(layout.builds, 'build-1'), { recursive: true })
		await mkdir(path.join(layout.builds, 'build-2'))
		const log = vi.fn<(line: string) => void>()
		const missingRunsc = { command: [path.join(layout.directory, 'no-runsc')], root: layout.runscRoot }

		// Act
		await removeLeftOverBuilds(missingRunsc, layout, log, abortSignal)

		// Assert
		expect(log.mock.calls).toEqual([
			[expect.stringContaining('Removing the build build-1, which is over, failed')],
			[expect.stringContaining('Removing the build build-2, which is over, failed')],
		])
	})
})
