import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { builtImageReference, type SandboxBackend } from '@mesh-flow/sandbox'
import type { BaseImageDigest } from '@mesh-flow/sandbox-image'
import { neverSettles, settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished, vi } from 'vitest'
import { openDeployment } from '../src/app/deployment.mts'
import { sandboxImages } from '../src/app/sandbox-images.mts'
import { withPackedApp } from '../src/cli/with-packed-app.mts'
import { Engine } from '../src/engine/engine.mts'
import type { RunStatus } from '../src/runs/run-record.mts'
import { openRunStore } from '../src/runs/run-store.mts'
import { countingBuild, dockerfileApp } from './support/dockerfile-app.mts'
import { hostBackend, hostSandboxLayout } from './support/host-backend.mts'
import { runtimeScript, userRun } from './support/test-app.mts'

const broken = { broken: runtimeScript(`mailbox.send({ type: 'failed', error: 'The plan was rejected.' })`) }
const baseDigest = (): Promise<BaseImageDigest> => Promise.resolve({ success: true, digest: `sha256:${'1'.repeat(64)}` })
const deadlines = () => ({ pause: duration.of('5s').toAbortSignal(), backend: duration.of('10s').toAbortSignal() })

/** An engine on the host backend whose deploys build Dockerfile images, closed when the test ends. */
async function openEngine(backend: SandboxBackend, abortSignal: AbortSignal) {
	const directory = await temporaryDirectory()
	const { findBuild } = countingBuild()
	const images = sandboxImages({ backend, scratch: path.join(directory, 'image-builds'), log: () => undefined, findBuild, baseDigest })
	const deployment = await openDeployment(path.join(directory, 'app'), abortSignal, () => undefined, images)
	onTestFinished(() => deployment.close())
	const engine = await Engine.open(
		{ backend, store: openRunStore(path.join(directory, 'runs')), deployment, layout: hostSandboxLayout },
		abortSignal,
	)
	onTestFinished(() => engine.close(deadlines()))
	const deploy = async (hash: string) =>
		withPackedApp(await dockerfileApp(broken, hash), (tarball) => deployment.deploy(tarball, abortSignal), abortSignal)
	return { engine, deploy }
}

async function untilStatus(engine: Engine, id: string, status: RunStatus): Promise<void> {
	await vi.waitFor(
		() => {
			expect(engine.get(id).status).toBe(status)
		},
		{ timeout: 10_000 },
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
		await vi.waitFor(async () => {
			expect(await backend.builtImages(abortSignal)).toEqual([second.sandbox.image])
		})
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
		await backend.importImage('', leftOver, abortSignal)

		// Act
		await openEngine(backend, abortSignal)

		// Assert
		await vi.waitFor(async () => {
			expect(await backend.builtImages(abortSignal)).toEqual([])
		})
	})

	test('lets the deployment close while listing the images never settles', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		const backend: SandboxBackend = { ...hostBackend(path.join(directory, 'sandboxes')), builtImages: () => neverSettles() }
		const images = sandboxImages({ backend, scratch: path.join(directory, 'image-builds'), log: () => undefined })
		const deployment = await openDeployment(path.join(directory, 'app'), abortSignal, () => undefined, images)
		const removing = deployment.removeUnusedImages(() => new Set())

		// Act
		const closing = deployment.close()

		// Assert
		await expect(settlesWithin(Promise.all([closing, removing]), duration.of('2s'))).resolves.toBeDefined()
	})
})
