import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { duration } from '@mesh-flow/duration'
import { settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { writeOciArchive } from '../src/oci-archive.mts'
import { ociBlobPath } from '../src/oci-blob.mts'
import type { Progress } from '../src/progress.mts'

const run = promisify(execFile)

/** How long a stopped packing may take to settle. */
const promptly = duration.of('5s')

const Descriptor = z.looseObject({ digest: z.string(), size: z.number() })
const Index = z.looseObject({ manifests: z.array(Descriptor) })
const Manifest = z.looseObject({ config: Descriptor, layers: z.array(Descriptor) })

/** Where the blob `digest` is in the unpacked layout `layout`. */
function blobFile(layout: string, digest: string): string {
	return path.join(layout, ociBlobPath(digest))
}

/** A folder with a root filesystem holding one file, and where to write its archive. */
async function packing(): Promise<{ readonly directory: string; readonly rootfs: string; readonly archive: string }> {
	const directory = await temporaryDirectory()
	const rootfs = path.join(directory, 'rootfs')
	await mkdir(rootfs)
	await writeFile(path.join(rootfs, 'marker'), 'mine\n')
	return { directory, rootfs, archive: path.join(directory, 'image.tar') }
}

/** `packed` when `writing` fulfils, or the message it rejects with. */
async function outcomeOf(writing: Promise<void>): Promise<string> {
	return writing.then(
		() => 'packed',
		(error: unknown) => (error instanceof Error ? error.message : String(error)),
	)
}

/** What a process in the image starts with. */
const start = { environment: ['PATH=/usr/bin'], workingDirectory: '/' }

describe('writeOciArchive', () => {
	test('takes a packed layer, and refuses one that is a link, as a build step may leave it', async ({ abortSignal }) => {
		// Arrange
		const { directory, rootfs, archive } = await packing()
		const layer = path.join(directory, 'layer.tar')
		// Named from its folder, as GNU tar takes the `C:` of a full path for a host.
		await run('tar', ['-cf', path.basename(layer), '-C', rootfs, '.'], { cwd: directory, signal: abortSignal })
		const linked = path.join(directory, 'linked.tar')
		await symlink(layer, linked)

		// Act
		const packings = [layer, linked].map((packed) => outcomeOf(writeOciArchive({ layer: packed, ...start, archive, abortSignal })))

		// Assert
		expect(await Promise.all(packings)).toEqual(['packed', `The image's layer ${linked} is a link, which isn't taken.`])
	})

	test.skipIf(process.platform === 'win32')('refuses a packed layer that is a pipe, rather than wait on it', async ({ abortSignal }) => {
		// Arrange
		const { directory, archive } = await packing()
		const pipe = path.join(directory, 'pipe.tar')
		await run('mkfifo', [pipe], { signal: abortSignal })

		// Act
		const outcome = outcomeOf(writeOciArchive({ layer: pipe, ...start, archive, abortSignal }))

		// Assert
		expect(await outcome).toBe(`The image's layer ${pipe} isn't a file.`)
	})

	test.runIf(process.platform === 'win32')("packs with Git's tar, which takes a drive letter for a host", async ({ abortSignal }) => {
		// Arrange
		const { directory, archive } = await packing()
		const layer = path.join(directory, 'layer.tar')
		await writeFile(layer, 'a layer')
		const gitTools = path.join(process.env['ProgramFiles'] ?? '', 'Git', 'usr', 'bin')
		vi.stubEnv('PATH', `${gitTools}${path.delimiter}${process.env['PATH'] ?? ''}`)
		onTestFinished(() => {
			vi.unstubAllEnvs()
		})
		const { stdout: gitTar } = await run('tar', ['--version'], { signal: abortSignal })

		// Act
		const outcome = await outcomeOf(writeOciArchive({ layer, ...start, archive, abortSignal }))

		// Assert
		expect(gitTar).toContain('GNU tar')
		expect(outcome).toBe('packed')
		const { stdout: packed } = await run('tar', ['-tf', path.basename(archive)], { cwd: directory, signal: abortSignal })
		expect(packed.split('\n')).toEqual(expect.arrayContaining(['oci-layout', 'index.json']))
	})

	test('writes an OCI layout whose index, manifest and config name their blobs by digest', async ({ abortSignal }) => {
		// Arrange
		const { directory, rootfs, archive } = await packing()
		const layout = path.join(directory, 'layout')
		await mkdir(layout)

		// Act
		await writeOciArchive({ rootfs, ...start, archive, abortSignal })

		// Assert
		await run('tar', ['-xf', path.basename(archive), '-C', layout], { cwd: directory, signal: abortSignal })
		const index = Index.parse(JSON.parse(await readFile(path.join(layout, 'index.json'), 'utf8')))
		const [manifestDescriptor] = index.manifests
		if (manifestDescriptor === undefined) throw new Error('The index has no manifest.')
		const manifest = Manifest.parse(JSON.parse(await readFile(blobFile(layout, manifestDescriptor.digest), 'utf8')))
		for (const descriptor of [manifestDescriptor, manifest.config, ...manifest.layers]) {
			const content = await readFile(blobFile(layout, descriptor.digest))
			expect({ digest: `sha256:${createHash('sha256').update(content).digest('hex')}`, size: content.length }).toEqual({
				digest: descriptor.digest,
				size: descriptor.size,
			})
		}
	})

	test('reports each task of packing a layer, from the first update to the one it ended with', async ({ abortSignal }) => {
		// Arrange
		const { directory, rootfs, archive } = await packing()
		const layer = path.join(directory, 'layer.tar')
		await run('tar', ['-cf', layer, '-C', rootfs, '.'], { signal: abortSignal })
		const updates: Progress[] = []

		// Act
		await writeOciArchive({
			layer,
			...start,
			archive,
			progress: (update) => {
				updates.push(update)
			},
			abortSignal,
		})

		// Assert
		const ends = updates.filter(({ state }) => state !== 'running').map(({ task, state }) => `${task}: ${state}`)
		expect(ends).toEqual(['Copying the layer: done', 'Hashing the layer: done', 'Writing the image archive: done'])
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
