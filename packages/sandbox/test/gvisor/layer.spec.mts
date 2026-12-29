import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, lstat, mkdir, readdir, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { duration } from '@mesh-flow/duration'
import { describe, expect, onTestFinished, test } from 'vitest'
import { applyLayer } from '../../src/gvisor/layer.mts'
import { temporaryDirectory } from '@mesh-flow/test-support'
import { readOnlyMode } from '../support/read-only-mode.mts'

const execFileAsync = promisify(execFile)

function timeout(): AbortSignal {
	return duration.of('5s').toAbortSignal()
}

/** A file name so long that tar's warnings on {@link warnedFiles} of them are over the 1 MiB Node keeps of its output. */
const longName = 'x'.repeat(200)
const warnedFiles = 5000

/** What a layer archive has besides its files. */
interface LayerOptions {
	/** A folder in the layer that can't be written to. */
	readonly readOnlyFolder?: string
	/** The time each file was changed. */
	readonly changedAt?: string
}

/** A layer archive with these files, by path inside the layer. */
async function layerArchive(
	directory: string,
	files: Readonly<Record<string, string>>,
	{ readOnlyFolder, changedAt }: LayerOptions = {},
): Promise<string> {
	const content = path.join(directory, 'layer-content')
	for (const [file, text] of Object.entries(files)) {
		await mkdir(path.dirname(path.join(content, file)), { recursive: true })
		await writeFile(path.join(content, file), text)
	}
	const archive = path.join(directory, 'layer.tar')
	if (readOnlyFolder !== undefined) await chmod(path.join(content, readOnlyFolder), readOnlyMode)
	await execFileAsync('tar', ['-cf', archive, ...(changedAt === undefined ? [] : [`--mtime=${changedAt}`]), '-C', content, '.'])
	if (readOnlyFolder !== undefined) await chmod(path.join(content, readOnlyFolder), 0o755)
	return archive
}

describe('applyLayer', () => {
	test('deletes a whited-out file and adds the new ones', async () => {
		// Arrange
		const directory = await temporaryDirectory()
		const rootfs = path.join(directory, 'rootfs')
		await mkdir(path.join(rootfs, 'etc'), { recursive: true })
		await writeFile(path.join(rootfs, 'etc', 'old'), 'old')
		const archive = await layerArchive(directory, { 'etc/.wh.old': '', 'etc/new': 'new' })

		// Act
		await applyLayer(archive, rootfs, timeout())

		// Assert
		expect(await readdir(path.join(rootfs, 'etc'))).toEqual(['new'])
	})

	test('empties an opaque directory before the layer fills it', async () => {
		// Arrange
		const directory = await temporaryDirectory()
		const rootfs = path.join(directory, 'rootfs')
		await mkdir(path.join(rootfs, 'app'), { recursive: true })
		await writeFile(path.join(rootfs, 'app', 'lower'), 'lower')
		const archive = await layerArchive(directory, { 'app/.wh..wh..opq': '', 'app/upper': 'upper' })

		// Act
		await applyLayer(archive, rootfs, timeout())

		// Assert
		expect(await readdir(path.join(rootfs, 'app'))).toEqual(['upper'])
	})

	test('never writes or deletes through a symlink from a lower layer', async () => {
		// Arrange
		const directory = await temporaryDirectory()
		const outside = path.join(directory, 'outside')
		await mkdir(outside)
		await writeFile(path.join(outside, 'victim'), 'keep me')
		const rootfs = path.join(directory, 'rootfs')
		await mkdir(rootfs)
		await symlink(outside, path.join(rootfs, 'etc'))
		const archive = await layerArchive(directory, { 'etc/.wh.victim': '', 'etc/planted': 'planted' })

		// Act
		await applyLayer(archive, rootfs, timeout())

		// Assert
		expect(await readdir(outside)).toEqual(['victim'])
		expect((await lstat(path.join(rootfs, 'etc'))).isDirectory()).toBe(true)
		expect(existsSync(path.join(rootfs, 'etc', 'planted'))).toBe(true)
	})

	test('changes a folder that cannot be written to, and keeps the mode the layer gives it', async () => {
		// Arrange
		const directory = await temporaryDirectory()
		const rootfs = path.join(directory, 'rootfs')
		const below = path.join(rootfs, 'app')
		await mkdir(below, { recursive: true })
		await writeFile(path.join(below, 'old'), 'old')
		await chmod(below, readOnlyMode)
		const archive = await layerArchive(directory, { 'app/.wh.old': '', 'app/new': 'new' }, { readOnlyFolder: 'app' })
		// Writable again for whoever cleans up the test's files.
		onTestFinished(() => chmod(below, 0o755))

		// Act
		await applyLayer(archive, rootfs, timeout())

		// Assert
		expect(await readdir(below)).toEqual(['new'])
		expect((await stat(below)).mode & 0o777).toBe(readOnlyMode)
	})

	test('takes a file that its owner may not read', async () => {
		// Arrange
		const directory = await temporaryDirectory()
		const rootfs = path.join(directory, 'rootfs')
		await mkdir(rootfs)
		await writeFile(path.join(directory, 'shadow'), 'secret')
		const archive = path.join(directory, 'layer.tar')
		await execFileAsync('tar', ['-cf', archive, '--mode=0', '-C', directory, 'shadow'])

		// Act
		await applyLayer(archive, rootfs, timeout())

		// Assert
		expect((await stat(path.join(rootfs, 'shadow'))).mode & 0o777).toBe(0)
	})

	test('unpacks a layer tar has more to warn about than its output may hold', async () => {
		// Arrange
		const directory = await temporaryDirectory()
		const rootfs = path.join(directory, 'rootfs')
		await mkdir(rootfs)
		const files = Object.fromEntries(Array.from({ length: warnedFiles }, (_, index) => [`${longName}-${String(index)}`, '']))
		const archive = await layerArchive(directory, files, { changedAt: '2100-01-01' })

		// Act
		await applyLayer(archive, rootfs, timeout())

		// Assert
		expect(await readdir(rootfs)).toHaveLength(warnedFiles)
	})

	test.each(['.wh.', '.wh..', '.wh...'])('refuses the whiteout %j, which names no file', async (whiteout) => {
		// Arrange
		const directory = await temporaryDirectory()
		const rootfs = path.join(directory, 'rootfs')
		await mkdir(rootfs)
		await writeFile(path.join(rootfs, 'keep'), 'keep')
		const archive = await layerArchive(directory, { [`dir/${whiteout}`]: '' })

		// Act
		const applying = applyLayer(archive, rootfs, timeout())

		// Assert
		await expect(applying).rejects.toThrow('invalid whiteout')
		expect(existsSync(path.join(rootfs, 'keep'))).toBe(true)
	})
})
