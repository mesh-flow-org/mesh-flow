import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { writeOciArchive } from '@mesh-flow/sandbox-image'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { z } from 'zod'
import { BackendLifetime } from '../../src/backend-lifetime.mts'
import { builtImageReference } from '../../src/built-image.mts'
import { unpackOciArchive } from '../../src/gvisor/oci-archive.mts'
import { RootfsCache } from '../../src/gvisor/rootfs.mts'

const run = promisify(execFile)

const Descriptor = z.looseObject({ digest: z.string() })
const Index = z.looseObject({ manifests: z.array(Descriptor) })
const Manifest = z.looseObject({ layers: z.array(Descriptor) })

/** A JSON file of the unpacked layout, read with `schema`. */
async function readLayoutJson<Value>(schema: z.ZodType<Value>, file: string): Promise<Value> {
	return schema.parse(JSON.parse(await readFile(file, 'utf8')))
}

/** An OCI archive of a root filesystem with `files` in it, as the engine's builders write one. */
async function archiveOf(files: Readonly<Record<string, string>>, abortSignal: AbortSignal): Promise<string> {
	const directory = await temporaryDirectory()
	const rootfs = path.join(directory, 'rootfs')
	for (const [relative, content] of Object.entries(files)) {
		await mkdir(path.dirname(path.join(rootfs, relative)), { recursive: true })
		await writeFile(path.join(rootfs, relative), content)
	}
	const out = path.join(directory, 'image.tar')
	await writeOciArchive({ rootfs, environment: ['PATH=/usr/bin', 'TOOL=installed'], workingDirectory: '/workspace', out, abortSignal })
	return out
}

describe.skipIf(process.platform !== 'linux')('unpackOciArchive', () => {
	test('unpacks the layers and reads what a process starts with', async ({ abortSignal }) => {
		// Arrange
		const archive = await archiveOf({ 'opt/tool/version': '1.0\n' }, abortSignal)
		const rootfs = path.join(await temporaryDirectory(), 'rootfs')
		await mkdir(rootfs)

		// Act
		const start = await unpackOciArchive(archive, rootfs, abortSignal)

		// Assert
		expect(await readFile(path.join(rootfs, 'opt', 'tool', 'version'), 'utf8')).toBe('1.0\n')
		expect(start).toEqual({ environment: ['PATH=/usr/bin', 'TOOL=installed'], workingDirectory: '/workspace' })
	})

	test('picks the manifest for this architecture from an index of several', async ({ abortSignal }) => {
		// Arrange
		const archive = await archiveOf({ marker: 'mine\n' }, abortSignal)
		const layout = path.join(await temporaryDirectory(), 'layout')
		await mkdir(layout)
		await run('tar', ['-xf', archive, '-C', layout])
		const index = await readLayoutJson(Index, path.join(layout, 'index.json'))
		const [mine] = index.manifests
		const other = {
			...mine,
			digest: `sha256:${'0'.repeat(64)}`,
			platform: { os: 'linux', architecture: process.arch === 'arm64' ? 'amd64' : 'arm64' },
		}
		await writeFile(path.join(layout, 'index.json'), JSON.stringify({ ...index, manifests: [other, mine] }))
		const repacked = path.join(path.dirname(layout), 'repacked.tar')
		await run('tar', ['-cf', repacked, '-C', layout, '.'])
		const rootfs = path.join(path.dirname(layout), 'rootfs')
		await mkdir(rootfs)

		// Act
		await unpackOciArchive(repacked, rootfs, abortSignal)

		// Assert
		expect(await readFile(path.join(rootfs, 'marker'), 'utf8')).toBe('mine\n')
	})

	test('refuses a layer whose content does not match its digest', async ({ abortSignal }) => {
		// Arrange
		const archive = await archiveOf({ marker: 'mine\n' }, abortSignal)
		const layout = path.join(await temporaryDirectory(), 'layout')
		await mkdir(layout)
		await run('tar', ['-xf', archive, '-C', layout])
		const index = await readLayoutJson(Index, path.join(layout, 'index.json'))
		const manifestFile = path.join(layout, 'blobs', 'sha256', (index.manifests[0]?.digest ?? '').slice('sha256:'.length))
		const manifest = await readLayoutJson(Manifest, manifestFile)
		await writeFile(path.join(layout, 'blobs', 'sha256', (manifest.layers[0]?.digest ?? '').slice('sha256:'.length)), 'tampered')
		const repacked = path.join(path.dirname(layout), 'repacked.tar')
		await run('tar', ['-cf', repacked, '-C', layout, '.'])
		const rootfs = path.join(path.dirname(layout), 'rootfs')
		await mkdir(rootfs)

		// Act
		const unpacking = unpackOciArchive(repacked, rootfs, abortSignal)

		// Assert
		const tampered = `sha256:${createHash('sha256').update('tampered').digest('hex')}`
		await expect(unpacking).rejects.toThrow(`came in with the digest ${tampered}`)
	})
})

describe.skipIf(process.platform !== 'linux')('RootfsCache with built images', () => {
	test('imports a built image, finds it, and removes it again', async ({ abortSignal }) => {
		// Arrange
		const lifetime = new BackendLifetime()
		const cache = new RootfsCache(path.join(await temporaryDirectory(), 'images'), lifetime)
		const reference = builtImageReference('b'.repeat(64))
		const archive = await archiveOf({ marker: 'built\n' }, abortSignal)

		// Act
		await cache.import(archive, reference, abortSignal)
		const rootfs = await cache.get(reference, abortSignal)
		const marker = await readFile(path.join(rootfs.path, 'marker'), 'utf8')
		const imported = await cache.has(reference)
		const listed = await cache.built()
		await cache.remove(reference)

		// Assert
		expect(marker).toBe('built\n')
		expect(rootfs).toMatchObject({ environment: ['PATH=/usr/bin', 'TOOL=installed'], workingDirectory: '/workspace' })
		expect(imported).toBe(true)
		expect(listed).toEqual([reference])
		expect(await cache.has(reference)).toBe(false)
		expect(await cache.built()).toEqual([])
	})

	test('never pulls a built image it does not have', async ({ abortSignal }) => {
		// Arrange
		const cache = new RootfsCache(path.join(await temporaryDirectory(), 'images'), new BackendLifetime())
		const reference = builtImageReference('c'.repeat(64))

		// Act
		const getting = cache.get(reference, abortSignal)

		// Assert
		await expect(getting).rejects.toThrow(`The image ${reference} was never imported here, or it was removed: deploy the app again.`)
	})
})
