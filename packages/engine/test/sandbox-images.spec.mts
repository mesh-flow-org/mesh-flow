import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { connect } from 'node:net'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { appImageDockerfile } from '@mesh-flow/protocol'
import { isBuiltImage, type SandboxBackend, type SandboxSpecification } from '@mesh-flow/sandbox'
import { digestPrefix, type BaseImageDigest } from '@mesh-flow/sandbox-image'
import { neverSettles, settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished, vi } from 'vitest'
import { tarballFile, type DeployOptions } from '../src/app/deployment.mts'
import { builtImagesFile, sandboxImages, shownRefusals, type SandboxImages } from '../src/app/sandbox-images.mts'
import { withPackedApp } from '../src/cli/with-packed-app.mts'
import { countingBuild, dockerfileApp, manifestOf, pinnedDigest } from './support/dockerfile-app.mts'
import { hostBackend, hostSandboxLayout } from './support/host-backend.mts'
import { builtApp, runtimeScript } from './support/test-app.mts'

const hello = { hello: runtimeScript(`mailbox.send({ type: 'succeeded' })`) }
const movedDigest = `${digestPrefix}${'2'.repeat(64)}`
const promptly = duration.of('2s')

/** The sandbox `images` prepares for the app in `folder`, packed as a deploy packs it. */
async function preparePacked(
	images: SandboxImages,
	folder: string,
	abortSignal: AbortSignal,
	prepareOptions: DeployOptions = {},
): Promise<SandboxSpecification> {
	return withPackedApp(
		folder,
		async (tarball) => images.prepare(tarball, await manifestOf(folder), prepareOptions, abortSignal),
		abortSignal,
	)
}

describe('sandboxImages', () => {
	test('gives an app on a registry its image as it names it, building nothing', async ({ abortSignal }) => {
		// Arrange
		const { build } = countingBuild()
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend: hostBackend(await temporaryDirectory()),
			folder: await temporaryDirectory(),
			log: () => undefined,
			build,
		})
		const folder = await builtApp(hello)

		// Act
		const sandbox = await preparePacked(images, folder, abortSignal)

		// Assert
		expect(sandbox).toEqual({ image: 'host', cpus: 1, memoryMb: 512 })
		expect(build).not.toHaveBeenCalled()
	})

	test('builds a Dockerfile app once, and again when its base image moved or when asked to', async ({ abortSignal }) => {
		// Arrange
		const { build } = countingBuild()
		let current = pinnedDigest
		const lookUpBaseDigest = (): Promise<BaseImageDigest> => Promise.resolve({ success: true, digest: current })
		const backend = hostBackend(await temporaryDirectory())
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend,
			folder: await temporaryDirectory(),
			log: () => undefined,
			build,
			lookUpBaseDigest,
		})
		const folder = await dockerfileApp(hello)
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
		expect(build.mock.calls.map(([request]) => request.baseDigest)).toEqual([pinnedDigest, movedDigest, movedDigest])
		expect(await backend.hasImage(first.image, abortSignal)).toBe(true)
		expect(existsSync(build.mock.calls[0]?.[0].dockerfile ?? '')).toBe(false)
	})

	test('says it is building while it builds, and tells its listeners when it starts and ends', async ({ abortSignal }) => {
		// Arrange
		let duringBuild: unknown
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend: hostBackend(await temporaryDirectory()),
			folder: await temporaryDirectory(),
			log: () => undefined,
			build: async ({ archive }) => {
				duringBuild = images.building()
				await writeFile(archive, '')
			},
			lookUpBaseDigest: () => Promise.resolve({ success: true, digest: pinnedDigest }),
			now: () => new Date('2026-12-28T12:00:00.000Z'),
		})
		const changes = vi.fn<() => void>()
		images.onBuildingChange(changes, abortSignal)
		const folder = await dockerfileApp(hello)

		// Act
		await preparePacked(images, folder, abortSignal)

		// Assert
		expect(duringBuild).toEqual({ since: '2026-12-28T12:00:00.000Z' })
		expect(images.building()).toBeUndefined()
		expect(changes).toHaveBeenCalledTimes(2)
	})

	test('uses the image built before from the same files when the base image cannot be looked up', async ({ abortSignal }) => {
		// Arrange
		const { build } = countingBuild()
		const lines: string[] = []
		let lookUp: BaseImageDigest = { success: true, digest: pinnedDigest }
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend: hostBackend(await temporaryDirectory()),
			folder: await temporaryDirectory(),
			log: (line) => lines.push(line),
			build,
			lookUpBaseDigest: () => Promise.resolve(lookUp),
		})
		const folder = await dockerfileApp(hello)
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
			'ghcr.io wants a sign-in to look up node:26-slim. The sandbox image built before from the same Dockerfile, files and network is used.',
		)
	})

	test('builds on the base image as its tag stands when it cannot be looked up and nothing was built yet', async ({ abortSignal }) => {
		// Arrange
		const { build } = countingBuild()
		const lines: string[] = []
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend: hostBackend(await temporaryDirectory()),
			folder: await temporaryDirectory(),
			log: (line) => lines.push(line),
			build,
			lookUpBaseDigest: () => Promise.resolve({ success: false, problem: 'ghcr.io wants a sign-in to look up node:26-slim.' }),
		})
		const folder = await dockerfileApp(hello)

		// Act
		const sandbox = await preparePacked(images, folder, abortSignal)

		// Assert
		expect(isBuiltImage(sandbox.image)).toBe(true)
		expect(build).toHaveBeenCalledTimes(1)
		expect(build.mock.calls[0]?.[0]).not.toHaveProperty('baseDigest')
		expect(lines).toContain(
			'ghcr.io wants a sign-in to look up node:26-slim. The sandbox image is built on the base image as its tag stands.',
		)
	})

	test('refuses a Dockerfile app on E2B before it builds anything', async ({ abortSignal }) => {
		// Arrange
		const { build } = countingBuild()
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend: { ...hostBackend(await temporaryDirectory()), name: 'e2b' },
			folder: await temporaryDirectory(),
			log: () => undefined,
			build,
			lookUpBaseDigest: () => Promise.resolve({ success: true, digest: pinnedDigest }),
		})
		const folder = await dockerfileApp(hello)

		// Act
		const preparing = preparePacked(images, folder, abortSignal)

		// Assert
		await expect(preparing).rejects.toThrow("a Dockerfile app can't deploy on it.")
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
		const { build } = countingBuild()
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend: flaky,
			folder: await temporaryDirectory(),
			log: () => undefined,
			build,
			lookUpBaseDigest: () => Promise.resolve({ success: true, digest: pinnedDigest }),
		})
		const folder = await dockerfileApp(hello)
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
		expect(importedImage).toHaveBeenCalledTimes(2)
		const firstImage = importedImage.mock.calls[0]?.[1] ?? ''
		expect(removedImage).toHaveBeenCalledExactlyOnceWith(firstImage, expect.anything())
		expect(await backend.hasImage(firstImage, abortSignal)).toBe(false)
		expect(later.image).not.toBe(firstImage)
		expect(await backend.hasImage(later.image, abortSignal)).toBe(true)
	})

	test('gives a build its own proxy to reach the network through, and stops it once the build is done', async ({ abortSignal }) => {
		// Arrange
		const sockets: { readonly socket: string; readonly answered: boolean }[] = []
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend: hostBackend(await temporaryDirectory()),
			folder: await temporaryDirectory(),
			log: () => undefined,
			build: async ({ archive, proxy }) => {
				sockets.push({ socket: proxy.socket, answered: await listensOn(proxy.socket) })
				await writeFile(archive, '')
			},
			lookUpBaseDigest: () => Promise.resolve({ success: true, digest: pinnedDigest }),
		})
		const folder = await dockerfileApp(hello)

		// Act
		await preparePacked(images, folder, abortSignal)

		// Assert
		expect(sockets.map(({ answered }) => answered)).toEqual([true])
		expect(await listensOn(sockets[0]?.socket ?? '')).toBe(false)
	})

	test("refuses a build what the sandbox's network doesn't allow, and logs it", async ({ abortSignal }) => {
		// Arrange
		const lines: string[] = []
		const statuses: number[] = []
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend: hostBackend(await temporaryDirectory()),
			folder: await temporaryDirectory(),
			log: (line) => lines.push(line),
			build: async ({ archive, proxy }) => {
				statuses.push(await connectStatus(proxy.address, 'localhost:9'))
				await writeFile(archive, '')
			},
			lookUpBaseDigest: () => Promise.resolve({ success: true, digest: pinnedDigest }),
		})
		const folder = await dockerfileApp(hello)

		// Act
		await preparePacked(images, folder, abortSignal)

		// Assert
		expect(statuses).toEqual([403])
		expect(lines).toContain("Refused localhost:9: the app's `dockerfile()` has `network: []`, so a build reaches nothing.")
	})

	test('fails a build with each refusal of its network once, as a step that fails for want of a host only says it failed', async ({
		abortSignal,
	}) => {
		// Arrange
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend: hostBackend(await temporaryDirectory()),
			folder: await temporaryDirectory(),
			log: () => undefined,
			build: async ({ proxy }) => {
				// A step that retries is refused the same way each time.
				await connectStatus(proxy.address, 'localhost:9')
				await connectStatus(proxy.address, 'localhost:9')
				throw new Error('Line 2 of the Dockerfile failed: it exited with 22.')
			},
			lookUpBaseDigest: () => Promise.resolve({ success: true, digest: pinnedDigest }),
		})
		const folder = await dockerfileApp(hello)

		// Act
		const preparing = preparePacked(images, folder, abortSignal)

		// Assert
		await expect(preparing).rejects.toThrow(
			new Error(
				"Line 2 of the Dockerfile failed: it exited with 22.\nWhat the build's network refused:\nRefused localhost:9: the app's `dockerfile()` has `network: []`, so a build reaches nothing.",
			),
		)
	})

	test('shows at most 20 refusals in a failed build, and counts the rest', async ({ abortSignal }) => {
		// Arrange
		const refusedPorts = Array.from({ length: shownRefusals + 1 }, (_, index) => index + 1)
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend: hostBackend(await temporaryDirectory()),
			folder: await temporaryDirectory(),
			log: () => undefined,
			build: async ({ proxy }) => {
				for (const port of refusedPorts) await connectStatus(proxy.address, `localhost:${String(port)}`)
				throw new Error('Line 2 of the Dockerfile failed: it exited with 22.')
			},
			lookUpBaseDigest: () => Promise.resolve({ success: true, digest: pinnedDigest }),
		})
		const folder = await dockerfileApp(hello)

		// Act
		const failure = await preparePacked(images, folder, abortSignal).catch((error: unknown) => error)

		// Assert
		const lines = failure instanceof Error ? failure.message.split('\n') : []
		expect(lines.filter((line) => line.startsWith('Refused '))).toHaveLength(shownRefusals)
		expect(lines.at(-1)).toBe('and 1 more')
	})

	test('builds again when the network changed, as the image may have fetched what it now may not', async ({ abortSignal }) => {
		// Arrange
		const { build } = countingBuild()
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend: hostBackend(await temporaryDirectory()),
			folder: await temporaryDirectory(),
			log: () => undefined,
			build,
			lookUpBaseDigest: () => Promise.resolve({ success: true, digest: pinnedDigest }),
		})
		const folder = await dockerfileApp(hello)
		const manifest = await manifestOf(folder)
		const sandbox = { ...manifest.description.sandbox, network: [{ kind: 'deny', hosts: ['legacy.example.org'] }] } as const
		const tightened = { ...manifest, description: { ...manifest.description, sandbox } }

		// Act
		const [first, again] = await withPackedApp(
			folder,
			async (tarball) => [
				await images.prepare(tarball, manifest, {}, abortSignal),
				await images.prepare(tarball, tightened, {}, abortSignal),
			],
			abortSignal,
		)

		// Assert
		expect(again.image).not.toBe(first.image)
		expect(build).toHaveBeenCalledTimes(2)
	})

	test("builds with the backend's own builder when no build is given", async ({ abortSignal }) => {
		// Arrange
		const backend = hostBackend(await temporaryDirectory())
		const buildImage = vi.spyOn(backend, 'buildImage')
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend,
			folder: await temporaryDirectory(),
			log: () => undefined,
			lookUpBaseDigest: () => Promise.resolve({ success: true, digest: pinnedDigest }),
		})
		const folder = await dockerfileApp(hello)

		// Act
		const preparing = preparePacked(images, folder, abortSignal)

		// Assert
		const sandbox = await preparing
		expect(await backend.hasImage(sandbox.image, abortSignal)).toBe(true)
		expect(buildImage).toHaveBeenCalledWith(expect.objectContaining({ cpus: 1, memoryMb: 512 }))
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
		const { build } = countingBuild()
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend: oldNode,
			folder: await temporaryDirectory(),
			log: () => undefined,
			build,
			lookUpBaseDigest: () => Promise.resolve({ success: true, digest: pinnedDigest }),
		})
		const folder = await dockerfileApp(hello)
		const removedImage = vi.spyOn(oldNode, 'removeImage')

		// Act
		const preparing = preparePacked(images, folder, abortSignal)

		// Assert
		await expect(preparing).rejects.toThrow('The sandbox image has Node.js v22.12.0; the app needs 26 or newer.')
		expect(removedImage).toHaveBeenCalledWith(expect.toSatisfy(isBuiltImage), expect.anything())
	})

	test('settles promptly when aborted, also while a build never settles', async ({ abortSignal }) => {
		// Arrange
		const controller = new AbortController()
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend: hostBackend(await temporaryDirectory()),
			folder: await temporaryDirectory(),
			log: () => undefined,
			build: () => neverSettles(),
			lookUpBaseDigest: () => Promise.resolve({ success: true, digest: pinnedDigest }),
		})
		const folder = await dockerfileApp(hello)
		const manifest = await manifestOf(folder)
		const tarballFolder = await temporaryDirectory()
		const preparing = withPackedApp(
			folder,
			async (tarball) => {
				// withPackedApp removes its tarball once this settles, which the abort makes early: the build reads a copy.
				const kept = path.join(tarballFolder, tarballFile)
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
		const { build } = countingBuild()
		const log = vi.fn<(message: string) => void>()
		const imagesFolder = await temporaryDirectory()
		await writeFile(path.join(imagesFolder, builtImagesFile), '{"a":')
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend: hostBackend(await temporaryDirectory()),
			folder: imagesFolder,
			log,
			build,
			lookUpBaseDigest: () => Promise.resolve({ success: true, digest: pinnedDigest }),
		})
		const folder = await dockerfileApp(hello)
		const manifest = await manifestOf(folder)

		// Act
		const [built, again] = await withPackedApp(
			folder,
			async (tarball) => [
				await images.prepare(tarball, manifest, {}, abortSignal),
				await images.prepare(tarball, manifest, {}, abortSignal),
			],
			abortSignal,
		)

		// Assert
		expect(isBuiltImage(built.image)).toBe(true)
		expect(again).toEqual(built)
		expect(build).toHaveBeenCalledOnce()
		expect(log).toHaveBeenCalledWith(expect.stringContaining("The record of built sandbox images can't be read"))
	})

	test('clears what a build cut short left behind before the next deploy, not only after a restart', async ({ abortSignal }) => {
		// Arrange
		const { build } = countingBuild()
		const folder = await temporaryDirectory()
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend: hostBackend(await temporaryDirectory()),
			folder,
			log: () => undefined,
			build,
			lookUpBaseDigest: () => Promise.resolve({ success: true, digest: pinnedDigest }),
		})
		const app = await dockerfileApp(hello)
		await preparePacked(images, app, abortSignal)
		const leftOver = path.join(folder, 'builds', 'cut-short', 'left-over')
		await mkdir(path.dirname(leftOver), { recursive: true })
		await writeFile(leftOver, 'written after the deploy gave up')

		// Act
		await preparePacked(images, app, abortSignal)

		// Assert
		expect(existsSync(leftOver)).toBe(false)
	})

	test.for([
		{ kind: 'missing', replace: async (dockerfile: string) => rm(dockerfile) },
		{
			kind: 'a folder',
			replace: async (dockerfile: string) => {
				await rm(dockerfile)
				await mkdir(dockerfile)
			},
		},
	])('refuses an app whose Dockerfile is $kind, asking to build it again', async ({ replace }, { abortSignal }) => {
		// Arrange
		const { build } = countingBuild()
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend: hostBackend(await temporaryDirectory()),
			folder: await temporaryDirectory(),
			log: () => undefined,
			build,
			lookUpBaseDigest: () => Promise.resolve({ success: true, digest: pinnedDigest }),
		})
		const app = await dockerfileApp(hello)
		await replace(path.join(app, appImageDockerfile))

		// Act
		const preparing = preparePacked(images, app, abortSignal)

		// Assert
		await expect(preparing).rejects.toThrow(`The app has no ${appImageDockerfile}: build it again.`)
		expect(build).not.toHaveBeenCalled()
	})

	test('removes an image it imported and checked but could not record', async ({ abortSignal }) => {
		// Arrange
		const backend = hostBackend(await temporaryDirectory())
		const { build } = countingBuild()
		const imagesFolder = await temporaryDirectory()
		// A folder with something in it where the record goes, so it can't be written.
		await mkdir(path.join(imagesFolder, builtImagesFile, 'in-the-way'), { recursive: true })
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend,
			folder: imagesFolder,
			log: () => undefined,
			build,
			lookUpBaseDigest: () => Promise.resolve({ success: true, digest: pinnedDigest }),
		})
		const importedImage = vi.spyOn(backend, 'importImage')
		const folder = await dockerfileApp(hello)

		// Act
		const preparing = preparePacked(images, folder, abortSignal)

		// Assert
		await expect(preparing).rejects.toThrow(builtImagesFile)
		expect(importedImage).toHaveBeenCalledOnce()
		expect(await backend.hasImage(importedImage.mock.calls[0]?.[1] ?? '', abortSignal)).toBe(false)
	})
})

/** Whether something listens on the socket or named pipe `socket`. */
function listensOn(socket: string): Promise<boolean> {
	const { promise, resolve } = Promise.withResolvers<boolean>()
	const connection = connect(socket)
	connection.once('connect', () => {
		connection.destroy()
		resolve(true)
	})
	connection.once('error', () => {
		resolve(false)
	})
	return promise
}

/** The status a `CONNECT` to `target` gets from the proxy at `address`, `host:port`. */
function connectStatus(address: string, target: string): Promise<number> {
	const [host, port] = address.split(':')
	const { promise, resolve, reject } = Promise.withResolvers<number>()
	const connecting = httpRequest({ host, port: Number(port), method: 'CONNECT', path: target })
	onTestFinished(() => {
		connecting.destroy()
	})
	connecting.once('connect', (response, socket) => {
		socket.destroy()
		if (response.statusCode === undefined) reject(new Error('The proxy answered without a status.'))
		else resolve(response.statusCode)
	})
	connecting.once('error', reject)
	connecting.end()
	return promise
}
