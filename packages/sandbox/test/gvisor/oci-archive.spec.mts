import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { z } from 'zod'
import { unpackOciArchive } from '../../src/gvisor/oci-archive.mts'
import { archiveOf, archiveStart, blobFile, repackedArchive } from '../support/oci-archives.mts'

const Descriptor = z.looseObject({ digest: z.string() })
const Index = z.looseObject({ manifests: z.array(Descriptor) })
const Manifest = z.looseObject({ layers: z.array(Descriptor) })

/** A JSON file of the unpacked layout, read with `schema`. */
async function readLayoutJson<Value>(schema: z.ZodType<Value>, file: string): Promise<Value> {
	return schema.parse(JSON.parse(await readFile(file, 'utf8')))
}

/** The file of the first layer of the only image in the layout folder `layout`. */
async function layerFile(layout: string): Promise<string> {
	const index = await readLayoutJson(Index, path.join(layout, 'index.json'))
	const [manifestDescriptor] = index.manifests
	if (manifestDescriptor === undefined) throw new Error('The layout has no manifest.')
	const manifest = await readLayoutJson(Manifest, blobFile(layout, manifestDescriptor.digest))
	const [layer] = manifest.layers
	if (layer === undefined) throw new Error('The manifest has no layer.')
	return blobFile(layout, layer.digest)
}

/** An empty folder to unpack a root filesystem into. */
async function emptyRootfs(): Promise<string> {
	const rootfs = path.join(await temporaryDirectory(), 'rootfs')
	await mkdir(rootfs)
	return rootfs
}

describe.skipIf(process.platform !== 'linux')('unpackOciArchive', () => {
	test('unpacks the layers and reads what a process starts with', async ({ abortSignal }) => {
		// Arrange
		const archive = await archiveOf({ 'opt/tool/version': '1.0\n' }, abortSignal)
		const rootfs = await emptyRootfs()

		// Act
		const start = await unpackOciArchive(archive, rootfs, abortSignal)

		// Assert
		expect(await readFile(path.join(rootfs, 'opt', 'tool', 'version'), 'utf8')).toBe('1.0\n')
		expect(start).toEqual(archiveStart)
	})

	test('picks the manifest for this architecture from an index of several', async ({ abortSignal }) => {
		// Arrange
		const archive = await repackedArchive(
			await archiveOf({ marker: 'mine\n' }, abortSignal),
			async (layout) => {
				const index = await readLayoutJson(Index, path.join(layout, 'index.json'))
				const [mine] = index.manifests
				const otherArchitecture = process.arch === 'arm64' ? 'amd64' : 'arm64'
				const other = { ...mine, digest: `sha256:${'0'.repeat(64)}`, platform: { os: 'linux', architecture: otherArchitecture } }
				await writeFile(path.join(layout, 'index.json'), JSON.stringify({ ...index, manifests: [other, mine] }))
			},
			abortSignal,
		)
		const rootfs = await emptyRootfs()

		// Act
		await unpackOciArchive(archive, rootfs, abortSignal)

		// Assert
		expect(await readFile(path.join(rootfs, 'marker'), 'utf8')).toBe('mine\n')
	})

	test('refuses a layer whose content does not match its digest', async ({ abortSignal }) => {
		// Arrange
		const archive = await repackedArchive(
			await archiveOf({ marker: 'mine\n' }, abortSignal),
			async (layout) => writeFile(await layerFile(layout), 'tampered'),
			abortSignal,
		)
		const rootfs = await emptyRootfs()
		const tampered = `sha256:${createHash('sha256').update('tampered').digest('hex')}`

		// Act
		const unpacking = unpackOciArchive(archive, rootfs, abortSignal)

		// Assert
		await expect(unpacking).rejects.toThrow(`came in with the digest ${tampered}`)
	})

	test('refuses a manifest whose content does not match its digest', async ({ abortSignal }) => {
		// Arrange
		const archive = await repackedArchive(
			await archiveOf({ marker: 'mine\n' }, abortSignal),
			async (layout) => {
				const index = await readLayoutJson(Index, path.join(layout, 'index.json'))
				const [manifest] = index.manifests
				if (manifest === undefined) throw new Error('The layout has no manifest.')
				const file = blobFile(layout, manifest.digest)
				await writeFile(file, `${await readFile(file, 'utf8')} `)
			},
			abortSignal,
		)

		// Act
		const failure: unknown = await unpackOciArchive(archive, await emptyRootfs(), abortSignal).then(
			() => undefined,
			(caught: unknown) => caught,
		)

		// Assert
		expect(failure).toBeInstanceOf(Error)
		expect(String(failure)).toContain('has no readable manifest')
		expect(String(failure instanceof Error ? failure.cause : undefined)).toContain('came in with the digest')
	})

	test('refuses a blob that is a symbolic link', async ({ abortSignal }) => {
		// Arrange
		const archive = await repackedArchive(
			await archiveOf({ marker: 'mine\n' }, abortSignal),
			async (layout) => {
				const layer = await layerFile(layout)
				await rm(layer)
				// A link that stays in the layout, so any tar keeps it as a link.
				await symlink(path.relative(path.dirname(layer), path.join(layout, 'index.json')), layer)
			},
			abortSignal,
		)
		const rootfs = await emptyRootfs()

		// Act
		const unpacking = unpackOciArchive(archive, rootfs, abortSignal)

		// Assert
		await expect(unpacking).rejects.toThrow("in the image archive isn't a file.")
	})
})
