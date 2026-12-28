import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { abortable, builtImageReference, type SandboxBackend } from '@mesh-flow/sandbox'
import type { BaseImageDigest } from '@mesh-flow/sandbox-image'
import { neverSettles, settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished, vi } from 'vitest'
import { openDeployment, type DeploymentVersion } from '../src/app/deployment.mts'
import { sandboxImages, type ImageBuild } from '../src/app/sandbox-images.mts'
import { withPackedApp } from '../src/cli/with-packed-app.mts'
import { Engine } from '../src/engine/engine.mts'
import type { RunStatus } from '../src/runs/run-record.mts'
import { openRunStore } from '../src/runs/run-store.mts'
import { closeDeadlines } from './support/close-deadlines.mts'
import { countingBuild, dockerfileApp, pinnedDigest } from './support/dockerfile-app.mts'
import { hostBackend, hostSandboxLayout } from './support/host-backend.mts'
import { runtimeScript, userRun } from './support/test-app.mts'

const broken = { broken: runtimeScript(`mailbox.send({ type: 'failed', error: 'The plan was rejected.' })`) }
const baseDigest = (): Promise<BaseImageDigest> => Promise.resolve({ success: true, digest: pinnedDigest })
const promptly = duration.of('2s')
const statusTimeout = duration.of('10s')

/** The host backend takes any archive path, so an import needs no file. */
const emptyArchive = ''

/** An engine on the host backend whose deploys build Dockerfile images, closed when the test ends. */
async function openEngine(
	backend: SandboxBackend,
	abortSignal: AbortSignal,
	findBuild: () => Promise<ImageBuild> = countingBuild().findBuild,
) {
	const directory = await temporaryDirectory()
	const images = sandboxImages({
		layout: hostSandboxLayout,
		backend,
		folder: path.join(directory, 'image-builds'),
		log: () => undefined,
		findBuild,
		baseDigest,
	})
	const deployment = await openDeployment(path.join(directory, 'app'), abortSignal, { images })
	onTestFinished(() => deployment.close())
	const engine = await Engine.open(
		{ backend, store: openRunStore(path.join(directory, 'runs')), deployment, layout: hostSandboxLayout },
		abortSignal,
	)
	onTestFinished(() => engine.close(closeDeadlines()))
	const deploy = async (hash: string) =>
		withPackedApp(await dockerfileApp(broken, hash), (tarball) => deployment.deploy(tarball, abortSignal), abortSignal)
	return { engine, deploy }
}

/** Waits until the built images `backend` has are `images`. */
async function untilBuiltImages(backend: SandboxBackend, images: readonly string[], abortSignal: AbortSignal): Promise<void> {
	await vi.waitFor(async () => {
		expect((await backend.builtImages(abortSignal)).toSorted()).toEqual(images.toSorted())
	})
}

/** A host backend whose image removals wait until `releaseRemovals` is called. */
function heldRemovals(folder: string) {
	const backend = hostBackend(folder)
	const { promise: released, resolve: releaseRemovals } = Promise.withResolvers<undefined>()
	const removeImage = vi.fn<SandboxBackend['removeImage']>(async (reference, abortSignal) => {
		await released
		await backend.removeImage(reference, abortSignal)
	})
	return { backend: { ...backend, removeImage }, removeImage, releaseRemovals }
}

async function untilStatus(engine: Engine, id: string, status: RunStatus): Promise<void> {
	await vi.waitFor(
		() => {
			expect(engine.get(id).status).toBe(status)
		},
		{ timeout: statusTimeout.to('ms') },
	)
}

describe.skipIf(process.platform !== 'linux')('removing sandbox images', () => {
	test('keeps an older image while a run uses it, removes it once the run is archived, and then refuses to bring the run back', async ({
		abortSignal,
	}) => {
		// Arrange
		const backend = hostBackend(path.join(await temporaryDirectory(), 'sandboxes'))
		const { engine, deploy } = await openEngine(backend, abortSignal)
		const first = await deploy('a'.repeat(64))
		const run = await engine.startRun({ ...userRun('broken'), abortSignal })
		await untilStatus(engine, run.id, 'failed')
		const second = await deploy('b'.repeat(64))

		// Act
		const whileUsed = await backend.builtImages(abortSignal)
		await engine.archive(run.id, abortSignal)
		await untilBuiltImages(backend, [second.sandbox.image], abortSignal)
		const unarchiving = engine.unarchive(run.id, abortSignal)
		const restarting = engine.restart(run.id, abortSignal)

		// Assert
		expect(whileUsed.toSorted()).toEqual([first.sandbox.image, second.sandbox.image].toSorted())
		await expect(unarchiving).rejects.toMatchObject({
			code: 'conflict',
			message: `Run ${run.id} can't be taken out of the archive: its sandbox image was removed after it was archived. Start a new run instead.`,
		})
		await expect(restarting).rejects.toMatchObject({
			code: 'conflict',
			message: `Run ${run.id} can't be restarted: its sandbox image was removed after it was archived. Start a new run instead.`,
		})
		expect(engine.get(run.id).archivedAt).toBeDefined()
	})

	test('removes a built image that nothing uses when it opens', async ({ abortSignal }) => {
		// Arrange
		const backend = hostBackend(path.join(await temporaryDirectory(), 'sandboxes'))
		const leftOver = builtImageReference('f'.repeat(64))
		await backend.importImage(emptyArchive, leftOver, abortSignal)

		// Act
		await openEngine(backend, abortSignal)
		await untilBuiltImages(backend, [], abortSignal)

		// Assert
		expect(await backend.hasImage(leftOver, abortSignal)).toBe(false)
	})

	test('refuses to take a run out of the archive while a removal under way takes its image', async ({ abortSignal }) => {
		// Arrange
		const { backend, removeImage, releaseRemovals } = heldRemovals(path.join(await temporaryDirectory(), 'sandboxes'))
		const { engine, deploy } = await openEngine(backend, abortSignal)
		const first = await deploy('a'.repeat(64))
		const run = await engine.startRun({ ...userRun('broken'), abortSignal })
		await untilStatus(engine, run.id, 'failed')
		await deploy('b'.repeat(64))
		await engine.archive(run.id, abortSignal)
		await vi.waitFor(() => {
			expect(removeImage).toHaveBeenCalledWith(first.sandbox.image, expect.anything())
		})

		// Act
		const unarchiving = engine.unarchive(run.id, abortSignal)
		releaseRemovals(undefined)

		// Assert
		await expect(unarchiving).rejects.toMatchObject({ code: 'conflict' })
		expect(engine.get(run.id).archivedAt).toBeDefined()
		expect(await backend.hasImage(first.sandbox.image, abortSignal)).toBe(false)
	})

	test('takes a run out of the archive while a deploy builds an image, without waiting for it', async ({ abortSignal }) => {
		// Arrange
		const backend = hostBackend(path.join(await temporaryDirectory(), 'sandboxes'))
		const { build } = countingBuild()
		const { promise: buildReleased, resolve: releaseBuild } = Promise.withResolvers<undefined>()
		let builds = 0
		const heldSecondBuild: ImageBuild = async (options) => {
			builds += 1
			if (builds > 1) await buildReleased
			await build(options)
		}
		const { engine, deploy } = await openEngine(backend, abortSignal, () => Promise.resolve(heldSecondBuild))
		await deploy('a'.repeat(64))
		const run = await engine.startRun({ ...userRun('broken'), abortSignal })
		await untilStatus(engine, run.id, 'failed')
		await engine.archive(run.id, abortSignal)
		const deploying = deploy('b'.repeat(64))
		onTestFinished(async () => {
			releaseBuild(undefined)
			await deploying
		})
		await vi.waitFor(() => {
			expect(builds).toBe(2)
		})

		// Act
		const unarchiving = engine.unarchive(run.id, abortSignal)

		// Assert
		await expect(settlesWithin(unarchiving, promptly)).resolves.toMatchObject({ id: run.id, archivedAt: undefined })
	})

	test('keeps the image a version had while it is held, after a rebuild of the same version', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		const backend = hostBackend(path.join(directory, 'sandboxes'))
		const { findBuild } = countingBuild()
		const images = sandboxImages({
			layout: hostSandboxLayout,
			backend,
			folder: path.join(directory, 'image-builds'),
			log: () => undefined,
			findBuild,
			baseDigest,
		})
		const deployment = await openDeployment(path.join(directory, 'app'), abortSignal, { images })
		onTestFinished(() => deployment.close())
		const { promise: letGo, resolve: release } = Promise.withResolvers<undefined>()
		const holds: Promise<unknown>[] = []
		onTestFinished(async () => {
			release(undefined)
			await Promise.all(holds)
		})
		/** Holds the current version until the test ends, and gives it. */
		const holdCurrent = () =>
			new Promise<DeploymentVersion | undefined>((resolve) => {
				holds.push(
					deployment.withCurrent(async (current) => {
						resolve(current)
						await letGo
					}),
				)
			})
		const folder = await dockerfileApp(broken)

		// Act
		const [held, rebuilt] = await withPackedApp(
			folder,
			async (tarball) => {
				await deployment.deploy(tarball, abortSignal)
				const heldBefore = await holdCurrent()
				await deployment.deploy(tarball, abortSignal, { rebuild: true })
				const heldAfter = await holdCurrent()
				await deployment.removeUnusedImages(() => new Set())
				return [heldBefore, heldAfter]
			},
			abortSignal,
		)

		// Assert
		expect(rebuilt?.version).toBe(held?.version)
		expect(rebuilt?.sandbox.image).not.toBe(held?.sandbox.image)
		expect(await backend.hasImage(held?.sandbox.image ?? '', abortSignal)).toBe(true)
	})
})

describe('removing sandbox images, on any platform', () => {
	test('lets the deployment close while listing the images never settles', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		const backend: SandboxBackend = { ...hostBackend(path.join(directory, 'sandboxes')), builtImages: () => neverSettles() }
		const images = sandboxImages({ layout: hostSandboxLayout, backend, folder: path.join(directory, 'image-builds'), log: () => undefined })
		const deployment = await openDeployment(path.join(directory, 'app'), abortSignal, { images })
		const removing = deployment.removeUnusedImages(() => new Set())

		// Act
		const closing = deployment.close()

		// Assert
		await expect(settlesWithin(Promise.all([closing, removing]), promptly)).resolves.toBeDefined()
	})

	test('lets a look for an image after a removal stop once the deployment closes, also when it never settles', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		const deployment = await openDeployment(path.join(directory, 'app'), abortSignal)
		const looking = deployment.afterImageRemoval((lookAbortSignal) => abortable(neverSettles(), lookAbortSignal), abortSignal)

		// Act
		const closing = deployment.close()

		// Assert
		await expect(settlesWithin(Promise.allSettled([closing, looking]), promptly)).resolves.toBeDefined()
		await expect(looking).rejects.toThrow()
	})

	test('lets the deployment close while removing an image never settles', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		const backend: SandboxBackend = { ...hostBackend(path.join(directory, 'sandboxes')), removeImage: () => neverSettles() }
		await backend.importImage(emptyArchive, builtImageReference('f'.repeat(64)), abortSignal)
		const images = sandboxImages({ layout: hostSandboxLayout, backend, folder: path.join(directory, 'image-builds'), log: () => undefined })
		const deployment = await openDeployment(path.join(directory, 'app'), abortSignal, { images })
		const removing = deployment.removeUnusedImages(() => new Set())

		// Act
		const closing = deployment.close()

		// Assert
		await expect(settlesWithin(Promise.all([closing, removing]), promptly)).resolves.toBeDefined()
	})
})
