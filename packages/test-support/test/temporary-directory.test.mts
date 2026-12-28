import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, inject, test } from 'vitest'
import { temporaryDirectory } from '../src/_module/test-support.mts'

describe('temporaryDirectory', () => {
	test("makes an empty directory in the run's root, in a folder named after the test file", async () => {
		// Act
		const directory = await temporaryDirectory()

		// Assert
		expect(path.dirname(directory)).toBe(path.join(inject('temporaryRoot'), 'temporary-directory'))
		expect((await stat(directory)).isDirectory()).toBe(true)
		expect(await readdir(directory)).toEqual([])
	})

	test('makes a new directory on each call', async () => {
		// Act
		const first = await temporaryDirectory()
		const second = await temporaryDirectory()

		// Assert
		expect(first).not.toBe(second)
	})
})
