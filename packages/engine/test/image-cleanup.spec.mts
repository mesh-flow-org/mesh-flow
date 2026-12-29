import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { abortable, builtImageReference, type SandboxBackend } from '@mesh-flow/sandbox'
import type { BaseImageDigest } from '@mesh-flow/sandbox-image'
import { neverSettles, settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished, vi } from 'vitest'
import { openDeployment, type DeploymentVersion } from '../src/app/deployment.mts'
import { sandboxImages, type BuildImage } from '../src/app/sandbox-images.mts'
import { withPackedApp } from '../src/cli/with-packed-app.mts'
import { Engine } from '../src/engine/engine.mts'
import type { RunRecord, RunStatus } from '../src/runs/run-record.mts'
import { openRunStore, type RunStore } from '../src/runs/run-store.mts'
import { closeDeadlines } from './support/close-deadlines.mts'
import { countingBuild, dockerfileApp, firstSourceHash, pinnedDigest, secondSourceHash } from './support/dockerfile-app.mts'
import { hostBackend, hostSandboxLayout } from './support/host-backend.mts'
import { runtimeScript, userRun } from './support/test-app.mts'

const broken = { broken: runtimeScript(`mailbox.send({ type: 'failed', error: 'The plan was rejected.' })`) }
const lookUpBaseDigest = (): Promise<BaseImageDigest> => Promise.resolve({ success: true, digest: pinnedDigest })
const promptly = duration.of('2s')
const statusTimeout = duration.of('10s')

/** The hash of a third image source, for a third deploy. */
const thirdSourceHash = 'c'.repeat(64)

/** The tag of an image a crash left, which no version or run names. */
const leftOverTag = 'f'.repeat(64)

/** The host backend takes any archive path, so an import needs no file. */
const emptyArchive = ''

/** What {@link openEngine} opens the engine with, apart from its backend. */
interface OpenEngineOptions {
	/** The build each deploy runs. Default: one that writes an empty archive. */
	readonly build?: BuildImage
	/** The engine's home. Default: a new one. */
	readonly directory?: string
	/** Changes the run store the engine saves to, such as to make saves fail. */
	readonly wrapStore?: (runs: RunStore) => RunStore
}

/** A deployment in `directory` that builds its images with `build` for `backend`, closed when the test ends. */
async function openImageDeployment(
	backend: SandboxBackend,
	directory: string,
	abortSignal: AbortSignal,
	build: BuildImage = countingBuild().build,
) {
	const images = sandboxImages({
		layout: hostSandboxLayout,
		backend,
		folder: path.join(directory, 'image-builds'),
		log: () => undefined,
		build,
		lookUpBaseDigest,
	})
	const deployment = await openDeployment(path.join(directory, 'app'), abortSignal, { images })
	onTestFinished(() => deployment.close())
	return deployment
}

/** An engine on the host backend whose deploys build Dockerfile images, closed when the test ends. */
async function openEngine(
	backend: SandboxBackend,
	abortSignal: AbortSignal,
	{ build, directory, wrapStore = (runs) => runs }: OpenEngineOptions = {},
) {
	const home = directory ?? (await temporaryDirectory())
	const deployment = await openImageDeployment(backend, home, abortSignal, build)
	const engine = await Engine.open(
		{ backend, store: wrapStore(openRunStore(path.join(home, 'runs'))), deployment, layout: hostSandboxLayout },
		abortSignal,
	)
	onTestFinished(() => engine.close(closeDeadlines()))
	const deploy = async (hash: string) =>
		withPackedApp(await dockerfileApp(broken, hash), (tarball) => deployment.deploy(tarball, abortSignal), abortSignal)
	return { engine, deployment, deploy }
}

/** `runs`, except that saving a record `fails` is true for fails, as on a full disk. */
function failingSaves(runs: RunStore, fails: (record: RunRecord) => boolean): RunStore {
	return {
		...runs,
		save: async (record) => {
			if (fails(record)) throw new Error('The disk is full.')
			await runs.save(record)
		},
	}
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
		const first = await deploy(firstSourceHash)
		const run = await engine.startRun({ ...userRun('broken'), abortSignal })
		await untilStatus(engine, run.id, 'failed')
		const second = await deploy(secondSourceHash)
		const whileUsed = await backend.builtImages(abortSignal)

		// Act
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

	test("keeps a run's image when archiving it isn't saved, and leaves the run as it was", async ({ abortSignal }) => {
		// Arrange
		const backend = hostBackend(path.join(await temporaryDirectory(), 'sandboxes'))
		const { engine, deploy } = await openEngine(backend, abortSignal, {
			wrapStore: (runs) => failingSaves(runs, (record) => record.archivedAt !== undefined),
		})
		const first = await deploy(firstSourceHash)
		const run = await engine.startRun({ ...userRun('broken'), abortSignal })
		await untilStatus(engine, run.id, 'failed')
		await deploy(secondSourceHash)

		// Act
		const [archiving] = await Promise.allSettled([engine.archive(run.id, abortSignal)])
		const third = await deploy(thirdSourceHash)

		// Assert
		expect(archiving).toMatchObject({ status: 'rejected', reason: { message: 'The disk is full.' } })
		expect(engine.get(run.id).archivedAt).toBeUndefined()
		await untilBuiltImages(backend, [first.sandbox.image, third.sandbox.image], abortSignal)
	})

	test("leaves a run archived when taking it out of the archive isn't saved", async ({ abortSignal }) => {
		// Arrange
		const backend = hostBackend(path.join(await temporaryDirectory(), 'sandboxes'))
		let archived = false
		const { engine, deploy } = await openEngine(backend, abortSignal, {
			wrapStore: (runs) => failingSaves(runs, (record) => archived && record.archivedAt === undefined),
		})
		await deploy(firstSourceHash)
		const run = await engine.startRun({ ...userRun('broken'), abortSignal })
		await untilStatus(engine, run.id, 'failed')
		const { archivedAt } = await engine.archive(run.id, abortSignal)
		archived = true

		// Act
		const unarchiving = engine.unarchive(run.id, abortSignal)

		// Assert
		await expect(unarchiving).rejects.toThrow('The disk is full.')
		expect(engine.get(run.id).archivedAt).toBe(archivedAt)
	})

	test("removes an archived run's image once its sandbox is gone, when a removal before that had to leave it", async ({ abortSignal }) => {
		// Arrange
		const host = hostBackend(path.join(await temporaryDirectory(), 'sandboxes'))
		const { promise: sandboxRemovable, resolve: letSandboxGo } = Promise.withResolvers<undefined>()
		let sandboxThere = true
		const backend: SandboxBackend = {
			...host,
			remove: async (id, removeAbortSignal) => {
				await sandboxRemovable
				await host.remove(id, removeAbortSignal)
				sandboxThere = false
			},
			removeImage: async (reference, removeAbortSignal) => {
				if (sandboxThere) throw new Error(`A sandbox still uses ${reference}.`)
				await host.removeImage(reference, removeAbortSignal)
			},
		}
		const { engine, deploy } = await openEngine(backend, abortSignal)
		await deploy(firstSourceHash)
		const run = await engine.startRun({ ...userRun('broken'), abortSignal })
		await untilStatus(engine, run.id, 'failed')
		const second = await deploy(secondSourceHash)
		await engine.archive(run.id, abortSignal)

		// Act
		letSandboxGo(undefined)

		// Assert
		await untilBuiltImages(backend, [second.sandbox.image], abortSignal)
	})

	test('removes a built image that nothing uses when it opens', async ({ abortSignal }) => {
		// Arrange
		const backend = hostBackend(path.join(await temporaryDirectory(), 'sandboxes'))
		const leftOver = builtImageReference(leftOverTag)
		await backend.importImage(emptyArchive, leftOver, abortSignal)

		// Act
		await openEngine(backend, abortSignal)
		await untilBuiltImages(backend, [], abortSignal)

		// Assert
		expect(await backend.hasImage(leftOver, abortSignal)).toBe(false)
	})

	test('keeps the images of the current version and of a run on an older one when it opens again', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		const backend = hostBackend(path.join(directory, 'sandboxes'))
		const before = await openEngine(backend, abortSignal, { directory })
		const first = await before.deploy(firstSourceHash)
		const run = await before.engine.startRun({ ...userRun('broken'), abortSignal })
		await untilStatus(before.engine, run.id, 'failed')
		const second = await before.deploy(secondSourceHash)
		await before.deployment.close()
		await before.engine.close(closeDeadlines())
		// The host backend keeps its images, but starts nothing once it's closed.
		const images = await backend.builtImages(abortSignal)
		const reopened = hostBackend(path.join(directory, 'sandboxes'))
		for (const image of [...images, builtImageReference(leftOverTag)]) await reopened.importImage(emptyArchive, image, abortSignal)

		// Act
		await openEngine(reopened, abortSignal, { directory })

		// Assert
		await untilBuiltImages(reopened, [first.sandbox.image, second.sandbox.image], abortSignal)
	})

	test('refuses to take a run out of the archive while a removal under way takes its image', async ({ abortSignal }) => {
		// Arrange
		const { backend, removeImage, releaseRemovals } = heldRemovals(path.join(await temporaryDirectory(), 'sandboxes'))
		const { engine, deploy } = await openEngine(backend, abortSignal)
		const first = await deploy(firstSourceHash)
		const run = await engine.startRun({ ...userRun('broken'), abortSignal })
		await untilStatus(engine, run.id, 'failed')
		await deploy(secondSourceHash)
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
		const heldSecondBuild: BuildImage = async (options) => {
			builds += 1
			if (builds > 1) await buildReleased
			await build(options)
		}
		const { engine, deploy } = await openEngine(backend, abortSignal, { build: heldSecondBuild })
		await deploy(firstSourceHash)
		const run = await engine.startRun({ ...userRun('broken'), abortSignal })
		await untilStatus(engine, run.id, 'failed')
		await engine.archive(run.id, abortSignal)
		const deploying = deploy(secondSourceHash)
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
		const deployment = await openImageDeployment(backend, directory, abortSignal)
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
		if (held === undefined) throw new Error('Nothing was current.')
		expect(rebuilt?.version).toBe(held.version)
		expect(rebuilt?.sandbox.image).not.toBe(held.sandbox.image)
		expect(await backend.hasImage(held.sandbox.image, abortSignal)).toBe(true)
	})
})

describe('removing sandbox images, on any platform', () => {
	test('lets the deployment close while listing the images never settles', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		const backend: SandboxBackend = { ...hostBackend(path.join(directory, 'sandboxes')), builtImages: () => neverSettles() }
		const deployment = await openImageDeployment(backend, directory, abortSignal)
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
		await backend.importImage(emptyArchive, builtImageReference(leftOverTag), abortSignal)
		const deployment = await openImageDeployment(backend, directory, abortSignal)
		const removing = deployment.removeUnusedImages(() => new Set())

		// Act
		const closing = deployment.close()

		// Assert
		await expect(settlesWithin(Promise.all([closing, removing]), promptly)).resolves.toBeDefined()
	})

	test('joins a removal that is queued and not begun, rather than queueing one more', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		const { backend, releaseRemovals } = heldRemovals(path.join(directory, 'sandboxes'))
		await backend.importImage(emptyArchive, builtImageReference(leftOverTag), abortSignal)
		const builtImages = vi.fn<SandboxBackend['builtImages']>((listAbortSignal) => backend.builtImages(listAbortSignal))
		const deployment = await openImageDeployment({ ...backend, builtImages }, directory, abortSignal)
		const underWay = deployment.removeUnusedImages(() => new Set())
		await vi.waitFor(() => {
			expect(builtImages).toHaveBeenCalledTimes(1)
		})

		// Act
		const waiting = deployment.removeUnusedImages(() => new Set())
		const joining = deployment.removeUnusedImages(() => new Set())
		releaseRemovals(undefined)
		await Promise.all([underWay, waiting, joining])

		// Assert
		expect(builtImages).toHaveBeenCalledTimes(2)
	})
})
