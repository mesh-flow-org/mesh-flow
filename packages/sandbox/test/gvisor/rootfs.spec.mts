import { execFile } from 'node:child_process'
import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { duration } from '@mesh-flow/duration'
import { writeOciArchive } from '@mesh-flow/sandbox-image'
import { settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished } from 'vitest'
import { BackendLifetime } from '../../src/backend-lifetime.mts'
import { builtImageReference } from '../../src/built-image.mts'
import { RootfsCache } from '../../src/gvisor/rootfs.mts'
import { archiveOf, archiveStart } from '../support/oci-archives.mts'
import { readOnlyMode } from '../support/read-only-mode.mts'

const run = promisify(execFile)

/** How soon a cache has to close with an import that never ends. */
const promptly = duration.of('5s')

/** How long a cache's lifetime may take to close once its test is done. */
const closeTimeout = duration.of('5s')

/** How many callers import one image at the same time. */
const callers = 6

/** A cache in a folder of its own, whose lifetime closes once the test is done. */
async function newCache(lifetime = new BackendLifetime()): Promise<RootfsCache> {
	onTestFinished(() => lifetime.close(closeTimeout.toAbortSignal()))
	return new RootfsCache(path.join(await temporaryDirectory(), 'images'), lifetime)
}

/** The folder that can't be written to in the archive {@link archiveWithReadOnlyFolder} writes. */
const readOnlyFolder = 'modules'

/** An OCI archive with a file in a {@link readOnlyFolder}, as `go mod download` leaves its modules. */
async function archiveWithReadOnlyFolder(abortSignal: AbortSignal): Promise<string> {
	const directory = await temporaryDirectory()
	const rootfs = path.join(directory, 'rootfs')
	const folder = path.join(rootfs, readOnlyFolder)
	await mkdir(folder, { recursive: true })
	await writeFile(path.join(folder, 'go.mod'), 'module example\n')
	await chmod(folder, readOnlyMode)
	// Writable again for whoever cleans up the test's files.
	onTestFinished(() => chmod(folder, 0o755))
	const archive = path.join(directory, 'image.tar')
	await writeOciArchive({ rootfs, ...archiveStart, archive, abortSignal })
	return archive
}

describe.skipIf(process.platform !== 'linux')('RootfsCache with built images', () => {
	test('imports a built image, finds it, and removes it again', async ({ abortSignal }) => {
		// Arrange
		const cache = await newCache()
		const reference = builtImageReference('b'.repeat(64))
		const archive = await archiveOf({ marker: 'built\n' }, abortSignal)

		// Act
		await cache.import(archive, reference, abortSignal)
		const rootfs = await cache.get(reference, abortSignal)
		const marker = await readFile(path.join(rootfs.path, 'marker'), 'utf8')
		const imported = await cache.has(reference, abortSignal)
		const listed = await cache.built(abortSignal)
		await cache.remove(reference, abortSignal)

		// Assert
		expect(marker).toBe('built\n')
		expect(rootfs).toMatchObject(archiveStart)
		expect(imported).toBe(true)
		expect(listed).toEqual([reference])
		expect(await cache.has(reference, abortSignal)).toBe(false)
		expect(await cache.built(abortSignal)).toEqual([])
	})

	test('leaves the root filesystem as the image has it, with nothing of its own in it', async ({ abortSignal }) => {
		// Arrange
		const cache = await newCache()
		const reference = builtImageReference('7'.repeat(64))
		const archive = await archiveOf({ marker: 'built\n' }, abortSignal)
		await cache.import(archive, reference, abortSignal)

		// Act
		const rootfs = await cache.get(reference, abortSignal)

		// Assert
		expect(await readdir(rootfs.path)).toEqual(['marker'])
	})

	test('imports and removes an image with a folder that cannot be written to', async ({ abortSignal }) => {
		// Arrange
		const cache = await newCache()
		const reference = builtImageReference('8'.repeat(64))
		const archive = await archiveWithReadOnlyFolder(abortSignal)

		// Act
		await cache.import(archive, reference, abortSignal)
		const rootfs = await cache.get(reference, abortSignal)
		const { mode } = await stat(path.join(rootfs.path, readOnlyFolder))
		await cache.remove(reference, abortSignal)

		// Assert
		expect(mode & 0o777).toBe(readOnlyMode)
		expect(await readdir(path.dirname(path.dirname(rootfs.path)))).toEqual([])
	})

	test('never pulls a built image it does not have', async ({ abortSignal }) => {
		// Arrange
		const cache = await newCache()
		const reference = builtImageReference('c'.repeat(64))

		// Act
		const getting = cache.get(reference, abortSignal)

		// Assert
		await expect(getting).rejects.toThrow(`The image ${reference} was never imported here, or it was removed: deploy the app again.`)
	})

	test('imports an image once when several callers import it at the same time', async ({ abortSignal }) => {
		// Arrange
		const cache = await newCache()
		const reference = builtImageReference('d'.repeat(64))
		const archive = await archiveOf({ marker: 'built\n' }, abortSignal)

		// Act
		const imports = await Promise.allSettled(Array.from({ length: callers }, () => cache.import(archive, reference, abortSignal)))

		// Assert
		expect(imports.map((settled) => settled.status)).toEqual(Array.from({ length: callers }, () => 'fulfilled'))
		expect(await cache.has(reference, abortSignal)).toBe(true)
	})

	test('leaves an image that is already there as it is, for the sandboxes that run on it', async ({ abortSignal }) => {
		// Arrange
		const cache = await newCache()
		const reference = builtImageReference('e'.repeat(64))
		const archive = await archiveOf({ marker: 'built\n' }, abortSignal)
		await cache.import(archive, reference, abortSignal)
		const before = await stat((await cache.get(reference, abortSignal)).path)

		// Act
		await cache.import(archive, reference, abortSignal)

		// Assert
		expect((await stat((await cache.get(reference, abortSignal)).path)).ino).toBe(before.ino)
	})

	test('imports an image again after a removal that ran at the same time', async ({ abortSignal }) => {
		// Arrange
		const cache = await newCache()
		const reference = builtImageReference('a'.repeat(64))
		const archive = await archiveOf({ marker: 'built\n' }, abortSignal)
		await cache.import(archive, reference, abortSignal)

		// Act
		await Promise.all([cache.remove(reference, abortSignal), cache.import(archive, reference, abortSignal)])
		await cache.import(archive, reference, abortSignal)

		// Assert
		expect(await cache.has(reference, abortSignal)).toBe(true)
	})

	test('leaves an image in place when its caller stopped waiting before the removal had its turn', async ({ abortSignal }) => {
		// Arrange
		const cache = await newCache()
		const reference = builtImageReference('9'.repeat(64))
		const archive = await archiveOf({ marker: 'built\n' }, abortSignal)
		await cache.import(archive, reference, abortSignal)
		const controller = new AbortController()
		const getting = cache.get(reference, abortSignal)

		// Act
		const removing = cache.remove(reference, controller.signal)
		removing.catch(() => undefined)
		controller.abort(new Error('Not waiting any more.'))
		await getting

		// Assert
		await expect(removing).rejects.toThrow('Not waiting any more.')
		expect(await cache.has(reference, abortSignal)).toBe(true)
	})

	test('refuses to import an image under a name it could pull', async ({ abortSignal }) => {
		// Arrange
		const cache = await newCache()
		const archive = await archiveOf({ marker: 'built\n' }, abortSignal)

		// Act
		const importing = cache.import(archive, 'node:26-slim', abortSignal)

		// Assert
		await expect(importing).rejects.toThrow('Only an image the engine built is imported, not node:26-slim.')
	})

	test('closes promptly while an import never ends', async ({ abortSignal }) => {
		// Arrange
		const lifetime = new BackendLifetime()
		const cache = await newCache(lifetime)
		// A named pipe nothing writes to: tar waits on it for ever.
		const archive = path.join(await temporaryDirectory(), 'never.tar')
		await run('mkfifo', [archive])
		const importing = cache.import(archive, builtImageReference('f'.repeat(64)), abortSignal)
		importing.catch(() => undefined)

		// Act
		// Given a minute, so only a close that stops the import settles in time.
		const closing = lifetime.close(duration.of('1m').toAbortSignal())

		// Assert
		await expect(settlesWithin(closing, promptly)).resolves.toBeUndefined()
		await expect(importing).rejects.toThrow()
	})
})
