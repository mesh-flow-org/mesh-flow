import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import * as tar from 'tar'
import { describe, expect } from 'vitest'
import { copyTarballWithout } from '../src/app/copy-tarball.mts'

/** Long enough that a copy takes several reads and writes, so an abort can come halfway. */
const largeLength = 5_000_000

/** The length of a file of ordinary size. */
const fileLength = 20_000

/** The length of a long folder name. */
const longNameLength = 200

/** How many such folders in each other still fit in the longest path Linux takes, but not below another one. */
const deepFolderCount = 19

/** A tarball of a folder with a small file, a large one, and a large one in `image`. */
async function packedApp(): Promise<string> {
	const directory = await temporaryDirectory()
	const folder = path.join(directory, 'app')
	await mkdir(path.join(folder, 'image', 'context'), { recursive: true })
	await writeFile(path.join(folder, 'image', 'context', 'large.bin'), Buffer.alloc(largeLength, 'context'))
	await writeFile(path.join(folder, 'image.json'), '{}')
	await writeFile(path.join(folder, 'main.mjs'), Buffer.alloc(largeLength, 'main'))
	const tarball = path.join(directory, 'app.tgz')
	await tar.create({ gzip: true, file: tarball, cwd: folder }, ['.'])
	return tarball
}

describe('copyTarballWithout', () => {
	test('copies everything but the folder', async ({ abortSignal }) => {
		// Arrange
		const source = await packedApp()
		const folder = await temporaryDirectory()
		const target = path.join(folder, 'app.tgz')

		// Act
		await copyTarballWithout('image', source, target, abortSignal)

		// Assert
		const unpacked = await temporaryDirectory()
		await tar.extract({ file: target, cwd: unpacked })
		expect((await readdir(unpacked)).toSorted()).toEqual(['image.json', 'main.mjs'])
		expect((await readFile(path.join(unpacked, 'main.mjs'))).equals(Buffer.alloc(largeLength, 'main'))).toBe(true)
		expect(await readdir(folder)).toEqual(['app.tgz'])
	})

	test('copies an app of many files whole', async ({ abortSignal }) => {
		// Arrange
		const app = await temporaryDirectory()
		// tar hung on this many files of this length when entries went straight into a new tarball.
		const names = Array.from({ length: 200 }, (_, index) => `${String(index)}.md`)
		await Promise.all(names.map((name) => writeFile(path.join(app, name), randomBytes(fileLength))))
		const source = path.join(await temporaryDirectory(), 'app.tgz')
		await tar.create({ gzip: true, file: source, cwd: app }, ['.'])
		const target = path.join(await temporaryDirectory(), 'app.tgz')

		// Act
		await copyTarballWithout('image', source, target, abortSignal)

		// Assert
		const sizes = new Map<string, number>()
		await tar.list({ file: target, onReadEntry: (entry) => sizes.set(entry.path, entry.size) })
		expect(names.map((name) => sizes.get(`./${name}`))).toEqual(names.map(() => fileLength))
	})

	test.skipIf(process.platform !== 'linux')("fails on a file it can't write, rather than leaving it out", async ({ abortSignal }) => {
		// Arrange
		const app = await temporaryDirectory()
		// Fits where the app was built, but not next to a target in a folder with a long name.
		const deep = path.join(...Array.from({ length: deepFolderCount }, () => 'd'.repeat(longNameLength)))
		await mkdir(path.join(app, deep), { recursive: true })
		await writeFile(path.join(app, deep, 'module.mjs'), '')
		const source = path.join(await temporaryDirectory(), 'app.tgz')
		await tar.create({ gzip: true, file: source, cwd: app }, ['.'])
		const folder = path.join(await temporaryDirectory(), 't'.repeat(longNameLength))
		await mkdir(folder)

		// Act
		const copying = copyTarballWithout('image', source, path.join(folder, 'app.tgz'), abortSignal)

		// Assert
		await expect(copying).rejects.toThrow('ENAMETOOLONG')
		expect(await readdir(folder)).toEqual([])
	})

	test('stops at an abort halfway, and leaves nothing behind', async () => {
		// Arrange
		const source = await packedApp()
		const folder = await temporaryDirectory()
		const abortController = new AbortController()

		// Act
		const copying = copyTarballWithout('image', source, path.join(folder, 'app.tgz'), abortController.signal)
		setImmediate(() => {
			abortController.abort(new Error('Ctrl+C'))
		})

		// Assert
		await expect(copying).rejects.toThrow()
		expect(await readdir(folder)).toEqual([])
	})

	test('fails on a file that is not a tarball, and leaves nothing behind', async ({ abortSignal }) => {
		// Arrange
		const folder = await temporaryDirectory()
		const source = path.join(await temporaryDirectory(), 'app.tgz')
		await writeFile(source, Buffer.from([0x1f, 0x8b, 0, 0]))

		// Act
		const copying = copyTarballWithout('image', source, path.join(folder, 'app.tgz'), abortSignal)

		// Assert
		await expect(copying).rejects.toThrow()
		expect(await readdir(folder)).toEqual([])
	})
})
