import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { appImageDockerfile, appManifestFile, AppManifest } from '@mesh-flow/protocol'
import { isBuiltImage, type SandboxBackend } from '@mesh-flow/sandbox'
import type { BaseImageDigest } from '@mesh-flow/sandbox-image'
import { neverSettles, settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect, vi } from 'vitest'
import { checkNode } from '../src/app/check-node.mts'
import { imageBuildingError, isImageBuilding, sandboxImages, type ImageBuild } from '../src/app/sandbox-images.mts'
import { EngineError } from '../src/engine/engine-error.mts'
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
	const build = vi.fn<ImageBuild>(async ({ archive }) => {
		await writeFile(archive, '')
	})
	return { build, findBuild: () => Promise.resolve(build) }
}

describe('sandboxImages', () => {
	test('gives an app on a registry its image as it names it, building nothing', async ({ abortSignal }) => {
		// Arrange
		const { build, findBuild } = countingBuild()
		const images = sandboxImages({
			backend: hostBackend(await temporaryDirectory()),
			folder: await temporaryDirectory(),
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
		const images = sandboxImages({ backend, folder: await temporaryDirectory(), log: () => undefined, findBuild, baseDigest })
		const folder = await dockerfileApp()
		const manifest = await manifestOf(folder)

		// Act
		const [first, again, moved, rebuilt, afterRebuild] = await withPackedApp(
			folder,
			async (tarball) => {
				const firstSandbox = await images.prepare(tarball, manifest, {}, abortSignal)
				const againSandbox = await images.prepare(tarball, manifest, {}, abortSignal)
				current = movedDigest
				const movedSandbox = await images.prepare(tarball, manifest, {}, abortSignal)
				const rebuiltSandbox = await images.prepare(tarball, manifest, { rebuild: true }, abortSignal)
				const afterRebuildSandbox = await images.prepare(tarball, manifest, {}, abortSignal)
				return [firstSandbox, againSandbox, movedSandbox, rebuiltSandbox, afterRebuildSandbox]
			},
			abortSignal,
		)

		// Assert
		expect(isBuiltImage(first.image)).toBe(true)
		expect(first).toMatchObject({ cpus: 1, memoryMb: 512 })
		expect(again).toEqual(first)
		expect(moved.image).not.toBe(first.image)
		expect(rebuilt.image).not.toBe(moved.image)
		expect(afterRebuild).toEqual(rebuilt)
		expect(build).toHaveBeenCalledTimes(3)
		expect(await backend.hasImage(first.image, abortSignal)).toBe(true)
		expect(existsSync(build.mock.calls[0]?.[0].dockerfile ?? '')).toBe(false)
	})

	test('says it is building while it builds, and tells its listeners when it starts and ends', async ({ abortSignal }) => {
		// Arrange
		let duringBuild: unknown
		const images = sandboxImages({
			backend: hostBackend(await temporaryDirectory()),
			folder: await temporaryDirectory(),
			log: () => undefined,
			findBuild: () =>
				Promise.resolve(async ({ archive }) => {
					duringBuild = images.building()
					await writeFile(archive, '')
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

	test('uses the image built before from the same files when the base image cannot be looked up', async ({ abortSignal }) => {
		// Arrange
		const { build, findBuild } = countingBuild()
		const lines: string[] = []
		let lookUp: BaseImageDigest = { success: true, digest }
		const images = sandboxImages({
			backend: hostBackend(await temporaryDirectory()),
			folder: await temporaryDirectory(),
			log: (line) => lines.push(line),
			findBuild,
			baseDigest: () => Promise.resolve(lookUp),
		})
		const folder = await dockerfileApp()
		const manifest = await manifestOf(folder)

		// Act
		const [built, offline] = await withPackedApp(
			folder,
			async (tarball) => {
				const builtSandbox = await images.prepare(tarball, manifest, {}, abortSignal)
				lookUp = { success: false, problem: 'ghcr.io wants a sign-in to look up node:26-slim.' }
				return [builtSandbox, await images.prepare(tarball, manifest, {}, abortSignal)]
			},
			abortSignal,
		)

		// Assert
		expect(offline).toEqual(built)
		expect(build).toHaveBeenCalledTimes(1)
		expect(lines).toContain(
			'ghcr.io wants a sign-in to look up node:26-slim. The sandbox image built before from the same Dockerfile and files is used.',
		)
	})

	test('builds on the base image as its tag stands when it cannot be looked up and nothing was built yet', async ({ abortSignal }) => {
		// Arrange
		const { build, findBuild } = countingBuild()
		const lines: string[] = []
		const images = sandboxImages({
			backend: hostBackend(await temporaryDirectory()),
			folder: await temporaryDirectory(),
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
			'ghcr.io wants a sign-in to look up node:26-slim. The sandbox image is built on the base image as its tag stands.',
		)
	})

	test('refuses a Dockerfile app on E2B before it builds anything', async ({ abortSignal }) => {
		// Arrange
		const { build, findBuild } = countingBuild()
		const images = sandboxImages({
			backend: { ...hostBackend(await temporaryDirectory()), name: 'e2b' },
			folder: await temporaryDirectory(),
			log: () => undefined,
			findBuild,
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
		await expect(preparing).rejects.toThrow("a sandbox image built here can't run on it yet.")
		expect(build).not.toHaveBeenCalled()
	})

	test('removes an image whose check never finished, so a later deploy builds it again', async ({ abortSignal }) => {
		// Arrange
		const backend = hostBackend(await temporaryDirectory())
		let failCreate = true
		const flaky: SandboxBackend = {
			...backend,
			create: (specification, createAbortSignal) =>
				failCreate ? Promise.reject(new Error('No room for a sandbox.')) : backend.create(specification, createAbortSignal),
		}
		const { build, findBuild } = countingBuild()
		const images = sandboxImages({
			backend: flaky,
			folder: await temporaryDirectory(),
			log: () => undefined,
			findBuild,
			baseDigest: () => Promise.resolve({ success: true, digest }),
		})
		const folder = await dockerfileApp()
		const manifest = await manifestOf(folder)
		const removedImage = vi.spyOn(flaky, 'removeImage')
		const importedImage = vi.spyOn(flaky, 'importImage')

		// Act
		const [failed, later] = await withPackedApp(
			folder,
			async (tarball) => {
				const failedPrepare = await images.prepare(tarball, manifest, {}, abortSignal).catch((error: unknown) => error)
				failCreate = false
				return [failedPrepare, await images.prepare(tarball, manifest, {}, abortSignal)]
			},
			abortSignal,
		)

		// Assert
		expect(failed).toEqual(new Error('No room for a sandbox.'))
		expect(build).toHaveBeenCalledTimes(2)
		const firstImage = importedImage.mock.calls[0]?.[1] ?? ''
		expect(removedImage).toHaveBeenCalledExactlyOnceWith(firstImage, expect.anything())
		expect(await backend.hasImage(firstImage, abortSignal)).toBe(false)
		expect(later.image).not.toBe(firstImage)
		expect(await backend.hasImage(later.image, abortSignal)).toBe(true)
	})

	test('needs Docker 25 or newer, or Podman, to build', async ({ abortSignal }) => {
		// Arrange
		const images = sandboxImages({
			backend: hostBackend(await temporaryDirectory()),
			folder: await temporaryDirectory(),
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
		await expect(preparing).rejects.toThrow(
			'Building the sandbox image needs Docker 25 or newer, or Podman, on the machine the engine runs on.',
		)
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
			folder: await temporaryDirectory(),
			log: () => undefined,
			findBuild,
			baseDigest: () => Promise.resolve({ success: true, digest }),
		})
		const folder = await dockerfileApp()
		const removedImage = vi.spyOn(oldNode, 'removeImage')

		// Act
		const preparing = withPackedApp(
			folder,
			async (tarball) => images.prepare(tarball, await manifestOf(folder), {}, abortSignal),
			abortSignal,
		)

		// Assert
		await expect(preparing).rejects.toThrow('The sandbox image has Node.js v22.12.0; the app needs 26 or newer.')
		expect(removedImage).toHaveBeenCalledWith(expect.toSatisfy(isBuiltImage), expect.anything())
	})

	test('settles promptly when aborted, also while a build never settles', async ({ abortSignal }) => {
		// Arrange
		const controller = new AbortController()
		const images = sandboxImages({
			backend: hostBackend(await temporaryDirectory()),
			folder: await temporaryDirectory(),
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
				// withPackedApp removes its tarball once this settles, which the abort makes early: the build reads a copy.
				const kept = path.join(tarballFolder, 'app.tgz')
				await writeFile(kept, await readFile(tarball))
				return images.prepare(kept, manifest, {}, controller.signal)
			},
			abortSignal,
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

	test('builds again when the record of built images is damaged', async ({ abortSignal }) => {
		// Arrange
		const { build, findBuild } = countingBuild()
		const lines: string[] = []
		const imagesFolder = await temporaryDirectory()
		await writeFile(path.join(imagesFolder, 'built-images.json'), '{"a":')
		const images = sandboxImages({
			backend: hostBackend(await temporaryDirectory()),
			folder: imagesFolder,
			log: (line) => lines.push(line),
			findBuild,
			baseDigest: () => Promise.resolve({ success: true, digest }),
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
		expect(build).toHaveBeenCalledOnce()
		expect(lines.some((line) => line.startsWith("The record of built sandbox images can't be read"))).toBe(true)
	})
})

describe('isImageBuilding', () => {
	test('tells a run refused while the image builds from other refusals', () => {
		// Arrange
		const refusals = [imageBuildingError(), new EngineError('unavailable', 'No key for the model.'), new Error('Other.')]

		// Act
		const building = refusals.map(isImageBuilding)

		// Assert
		expect(building).toEqual([true, false, false])
	})
})

describe('checkNode', () => {
	test('rejects when cut short, rather than blaming the image', async ({ abortSignal }) => {
		// Arrange
		const backend = hostBackend(await temporaryDirectory())
		const controller = new AbortController()
		const cutShort: SandboxBackend = {
			...backend,
			create: async (specification, createAbortSignal) => {
				const sandbox = await backend.create(specification, createAbortSignal)
				return {
					...sandbox,
					exec: () => {
						controller.abort(new Error('Shutting down.'))
						return Promise.reject(new Error('The command was killed.'))
					},
				}
			},
		}

		// Act
		const checking = checkNode(cutShort, { image: 'host', cpus: 1, memoryMb: 512 }, AbortSignal.any([abortSignal, controller.signal]))

		// Assert
		await expect(checking).rejects.toThrow('Shutting down.')
	})
})
