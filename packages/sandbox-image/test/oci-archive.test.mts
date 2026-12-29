import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { duration } from '@mesh-flow/duration'
import { settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { z } from 'zod'
import { writeOciArchive } from '../src/oci-archive.mts'

const run = promisify(execFile)

/** How long a stopped packing may take to settle. */
const promptly = duration.of('5s')

const Descriptor = z.looseObject({ digest: z.string(), size: z.number() })
const Index = z.looseObject({ manifests: z.array(Descriptor) })
const Manifest = z.looseObject({ config: Descriptor, layers: z.array(Descriptor) })

/** Where the blob a descriptor names is in the unpacked layout `layout`. */
function blobFile(layout: string, descriptor: z.infer<typeof Descriptor>): string {
	return path.join(layout, 'blobs', 'sha256', descriptor.digest.slice('sha256:'.length))
}

/** A folder with a root filesystem holding one file, and where to write its archive. */
async function packing(): Promise<{ readonly directory: string; readonly rootfs: string; readonly archive: string }> {
	const directory = await temporaryDirectory()
	const rootfs = path.join(directory, 'rootfs')
	await mkdir(rootfs)
	await writeFile(path.join(rootfs, 'marker'), 'mine\n')
	return { directory, rootfs, archive: path.join(directory, 'image.tar') }
}

/** What a process in the image starts with. */
const start = { environment: ['PATH=/usr/bin'], workingDirectory: '/' }

describe('writeOciArchive', () => {
	test('writes an OCI layout whose index, manifest and config name their blobs by digest', async ({ abortSignal }) => {
		// Arrange
		const { directory, rootfs, archive } = await packing()
		const layout = path.join(directory, 'layout')
		await mkdir(layout)

		// Act
		await writeOciArchive({ rootfs, ...start, archive, abortSignal })

		// Assert
		await run('tar', ['-xf', archive, '-C', layout], { signal: abortSignal })
		const index = Index.parse(JSON.parse(await readFile(path.join(layout, 'index.json'), 'utf8')))
		const [manifestDescriptor] = index.manifests
		if (manifestDescriptor === undefined) throw new Error('The index has no manifest.')
		const manifest = Manifest.parse(JSON.parse(await readFile(blobFile(layout, manifestDescriptor), 'utf8')))
		for (const descriptor of [manifestDescriptor, manifest.config, ...manifest.layers]) {
			const content = await readFile(blobFile(layout, descriptor))
			expect({ digest: `sha256:${createHash('sha256').update(content).digest('hex')}`, size: content.length }).toEqual({
				digest: descriptor.digest,
				size: descriptor.size,
			})
		}
	})

	test('stops when its abort signal aborts, and leaves nothing behind', async () => {
		// Arrange
		const { directory, rootfs, archive } = await packing()
		const controller = new AbortController()

		// Act
		const writing = writeOciArchive({ rootfs, ...start, archive, abortSignal: controller.signal })
		controller.abort(new Error('Shutting down.'))

		// Assert
		await expect(settlesWithin(writing, promptly)).rejects.toThrow()
		expect(await readdir(directory)).toEqual(['rootfs'])
	})
})
