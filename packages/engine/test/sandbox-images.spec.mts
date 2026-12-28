import { readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { appImageDockerfile, appManifestFile, AppManifest } from '@mesh-flow/protocol'
import { isBuiltImage, type SandboxBackend } from '@mesh-flow/sandbox'
import type { BaseImageDigest } from '@mesh-flow/sandbox-image'
import { neverSettles, settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect, vi } from 'vitest'
import { sandboxImages, type ImageBuild } from '../src/app/sandbox-images.mts'
import { withPackedApp } from '../src/cli/with-packed-app.mts'
import { hostBackend } from './support/host-backend.mts'
import { builtApp, runtimeScript } from './support/test-app.mts'

const hello = { hello: runtimeScript(`mailbox.send({ type: 'succeeded' })`) }
const digest = `sha256:${'1'.repeat(64)}`
const movedDigest = `sha256:${'2'.repeat(64)}`
const promptly = duration.of('2s')

/** A test app whose sandbox is built from a Dockerfile, as `mesh-flow build` packs one. */
async function dockerfileApp(): Promise<string> {
	const folder = await builtApp(hello)
	const manifestFile = path.join(folder, appManifestFile)
	const manifest = AppManifest.parse(JSON.parse(await readFile(manifestFile, 'utf8')))
	const description = {
		...manifest.description,
		sandbox: { dockerfile: { path: 'Dockerfile', context: '.' }, cpus: 1, memoryMb: 512, registries: [] },
	}
	await writeFile(manifestFile, JSON.stringify({ ...manifest, description, imageSource: { hash: 'a'.repeat(64) } }))
	await mkdir(path.join(folder, path.dirname(appImageDockerfile)), { recursive: true })
	await writeFile(path.join(folder, appImageDockerfile), 'FROM node:26-slim\nRUN echo ready\n')
	return folder
}

/** The manifest of the app in `folder`. */
async function manifestOf(folder: string): Promise<AppManifest> {
	return AppManifest.parse(JSON.parse(await readFile(path.join(folder, appManifestFile), 'utf8')))
}

/** A build that writes an empty archive, which the host backend takes as it is, and counts its calls. */
function countingBuild() {
	const build = vi.fn<ImageBuild>(async ({ out }) => {
		await writeFile(out, '')
	})
	return { build, findBuild: () => Promise.resolve(build) }
}

describe('sandboxImages', () => {
	test('gives an app on a registry its image as it names it, building nothing', async ({ abortSignal }) => {
		// Arrange
		const { build, findBuild } = countingBuild()
		const images = sandboxImages({
			backend: hostBackend(await temporaryDirectory()),
			scratch: await temporaryDirectory(),
			log: () => undefined,
			findBuild,
		})
		const folder = await builtApp(hello)

		// Act
		const sandbox = await withPackedApp(
			folder,
			async (tarball) => images.prepare(tarball, await manifestOf(folder), {}, abortSignal),
			abortSignal,
		)

		// Assert
		expect(sandbox).toEqual({ image: 'host', cpus: 1, memoryMb: 512 })
		expect(build).not.toHaveBeenCalled()
	})

	test('builds a Dockerfile app once, and again when its base image moved or when asked to', async ({ abortSignal }) => {
		// Arrange
		const { build, findBuild } = countingBuild()
		let current = digest
		const baseDigest = (): Promise<BaseImageDigest> => Promise.resolve({ success: true, digest: current })
		const backend = hostBackend(await temporaryDirectory())
		const images = sandboxImages({ backend, scratch: await temporaryDirectory(), log: () => undefined, findBuild, baseDigest })
		const folder = await dockerfileApp()
		const manifest = await manifestOf(folder)

		// Act
		const [first, again, moved, rebuilt] = await withPackedApp(
			folder,
			async (tarball) => {
				const firstSandbox = await images.prepare(tarball, manifest, {}, abortSignal)
				const againSandbox = await images.prepare(tarball, manifest, {}, abortSignal)
				current = movedDigest
				const movedSandbox = await images.prepare(tarball, manifest, {}, abortSignal)
				const rebuiltSandbox = await images.prepare(tarball, manifest, { rebuild: true }, abortSignal)
				return [firstSandbox, againSandbox, movedSandbox, rebuiltSandbox]
			},
			abortSignal,
		)

		// Assert
		expect(isBuiltImage(first.image)).toBe(true)
		expect(first).toMatchObject({ cpus: 1, memoryMb: 512 })
		expect(again).toEqual(first)
		expect(moved.image).not.toBe(first.image)
		expect(rebuilt).toEqual(moved)
		expect(build).toHaveBeenCalledTimes(3)
		expect(await backend.hasImage(first.image, abortSignal)).toBe(true)
		expect(await readFile(build.mock.calls[0]?.[0].dockerfile ?? '', 'utf8').catch(() => 'removed')).toBe('removed')
	})

	test('says it is building while it builds, and tells its listeners when it starts and ends', async ({ abortSignal }) => {
		// Arrange
		let duringBuild: unknown
		const images = sandboxImages({
			backend: hostBackend(await temporaryDirectory()),
			scratch: await temporaryDirectory(),
			log: () => undefined,
			findBuild: () =>
				Promise.resolve(async ({ out }) => {
					duringBuild = images.building()
					await writeFile(out, '')
				}),
			baseDigest: () => Promise.resolve({ success: true, digest }),
			now: () => new Date('2026-12-28T12:00:00.000Z'),
		})
		const changes = vi.fn()
		images.onChange(changes, abortSignal)
		const folder = await dockerfileApp()

		// Act
		await withPackedApp(folder, async (tarball) => images.prepare(tarball, await manifestOf(folder), {}, abortSignal), abortSignal)

		// Assert
		expect(duringBuild).toEqual({ since: '2026-12-28T12:00:00.000Z' })
		expect(images.building()).toBeUndefined()
		expect(changes).toHaveBeenCalledTimes(2)
	})

	test('goes by the Dockerfile and its files alone when the base image cannot be looked up', async ({ abortSignal }) => {
		// Arrange
		const { build, findBuild } = countingBuild()
		const lines: string[] = []
		const images = sandboxImages({
			backend: hostBackend(await temporaryDirectory()),
			scratch: await temporaryDirectory(),
			log: (line) => lines.push(line),
			findBuild,
			baseDigest: () => Promise.resolve({ success: false, problem: 'ghcr.io wants a sign-in to look up node:26-slim.' }),
		})
		const folder = await dockerfileApp()

		// Act
		const sandbox = await withPackedApp(
			folder,
			async (tarball) => images.prepare(tarball, await manifestOf(folder), {}, abortSignal),
			abortSignal,
		)

		// Assert
		expect(isBuiltImage(sandbox.image)).toBe(true)
		expect(build).toHaveBeenCalledTimes(1)
		expect(lines).toContain(
			'ghcr.io wants a sign-in to look up node:26-slim. The sandbox image is built again only when its Dockerfile or files change.',
		)
	})

	test('needs Docker or Podman to build', async ({ abortSignal }) => {
		// Arrange
		const images = sandboxImages({
			backend: hostBackend(await temporaryDirectory()),
			scratch: await temporaryDirectory(),
			log: () => undefined,
			findBuild: () => Promise.resolve(undefined),
			baseDigest: () => Promise.resolve({ success: true, digest }),
		})
		const folder = await dockerfileApp()

		// Act
		const preparing = withPackedApp(
			folder,
			async (tarball) => images.prepare(tarball, await manifestOf(folder), {}, abortSignal),
			abortSignal,
		)

		// Assert
		await expect(preparing).rejects.toThrow('Building the sandbox image needs Docker or Podman on the machine the engine runs on.')
	})

	test('refuses an image whose Node.js is too old, and removes it again', async ({ abortSignal }) => {
		// Arrange
		const backend = hostBackend(await temporaryDirectory())
		const oldNode: SandboxBackend = {
			...backend,
			create: async (specification, createAbortSignal) => {
				const sandbox = await backend.create(specification, createAbortSignal)
				return { ...sandbox, exec: () => Promise.resolve({ exitCode: 0, stdout: 'v22.12.0\n', stderr: '' }) }
			},
		}
		const { findBuild } = countingBuild()
		const images = sandboxImages({
			backend: oldNode,
			scratch: await temporaryDirectory(),
			log: () => undefined,
			findBuild,
			baseDigest: () => Promise.resolve({ success: true, digest }),
		})
		const folder = await dockerfileApp()
		const imported = vi.spyOn(oldNode, 'removeImage')

		// Act
		const preparing = withPackedApp(
			folder,
			async (tarball) => images.prepare(tarball, await manifestOf(folder), {}, abortSignal),
			abortSignal,
		)

		// Assert
		await expect(preparing).rejects.toThrow('The sandbox image has Node.js v22.12.0; the app needs 26 or newer.')
		expect(imported).toHaveBeenCalledTimes(1)
	})

	test('settles promptly when aborted, also while a build never settles', async () => {
		// Arrange
		const controller = new AbortController()
		const images = sandboxImages({
			backend: hostBackend(await temporaryDirectory()),
			scratch: await temporaryDirectory(),
			log: () => undefined,
			findBuild: () => Promise.resolve(() => neverSettles()),
			baseDigest: () => Promise.resolve({ success: true, digest }),
		})
		const folder = await dockerfileApp()
		const manifest = await manifestOf(folder)
		const tarballFolder = await temporaryDirectory()
		const preparing = withPackedApp(
			folder,
			async (tarball) => {
				const kept = path.join(tarballFolder, 'app.tgz')
				await writeFile(kept, await readFile(tarball))
				return images.prepare(kept, manifest, {}, controller.signal)
			},
			new AbortController().signal,
		)
		await vi.waitFor(() => {
			expect(images.building()).toBeDefined()
		})

		// Act
		controller.abort(new Error('Shutting down.'))

		// Assert
		await expect(settlesWithin(preparing, promptly)).rejects.toThrow('Shutting down.')
		expect(images.building()).toBeUndefined()
	})
})
