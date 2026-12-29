import { existsSync } from 'node:fs'
import path from 'node:path'
import type { AppManifest } from '@mesh-flow/protocol'
import { SandboxSpecification } from '@mesh-flow/sandbox'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished, vi } from 'vitest'
import { openDeployment, sandboxFile } from '../src/app/deployment.mts'
import type { SandboxImages } from '../src/app/sandbox-images.mts'
import { withPackedApp } from '../src/cli/with-packed-app.mts'
import type { ImageBuilding } from '../src/control/image-building.mts'
import { Engine } from '../src/engine/engine.mts'
import { openRunStore } from '../src/runs/run-store.mts'
import { closeDeadlines } from './support/close-deadlines.mts'
import { deferred } from './support/deferred.mts'
import { hostBackend, hostSandboxLayout } from './support/host-backend.mts'
import { builtApp, deployTestApp, runtimeScript, userRun } from './support/test-app.mts'

/** An app with one workflow that succeeds at once. */
const hello = { hello: runtimeScript(`mailbox.send({ type: 'succeeded' })`) }
/** The same app with a second workflow, so it deploys as a new version. */
const other = { ...hello, other: runtimeScript('') }

/** Images whose next build waits until the test lets it go, with what it then gives or throws. */
function heldImages() {
	let building: ImageBuilding | undefined
	let held: ReturnType<typeof deferred<SandboxSpecification | Error>> | undefined
	const images: SandboxImages = {
		prepare: async (_tarball: string, manifest: AppManifest) => {
			const sandbox = SandboxSpecification.parse(manifest.description.sandbox)
			if (held === undefined) return sandbox
			building = { since: '2026-12-28T12:00:00.000Z' }
			try {
				const outcome = await held.promise
				if (outcome instanceof Error) throw outcome
				return outcome
			} finally {
				building = undefined
				held = undefined
			}
		},
		building: () => building,
		onBuildingChange: () => undefined,
		removeUnused: () => Promise.resolve(),
	}
	return {
		images,
		hold: () => {
			held = deferred()
			return held
		},
	}
}

/** An engine on the host backend whose deployment builds with `images`, closed when the test ends. */
async function openEngine(images: SandboxImages, abortSignal: AbortSignal) {
	const directory = await temporaryDirectory()
	const backend = hostBackend(path.join(directory, 'sandboxes'))
	const root = path.join(directory, 'app')
	const deployment = await openDeployment(root, abortSignal, { images })
	onTestFinished(() => deployment.close())
	const engine = await Engine.open(
		{ backend, store: openRunStore(path.join(directory, 'runs')), deployment, layout: hostSandboxLayout },
		abortSignal,
	)
	onTestFinished(() => engine.close(closeDeadlines()))
	return { engine, deployment, root }
}

describe.skipIf(process.platform !== 'linux')('a deploy that builds the sandbox image', () => {
	test('refuses runs while it builds, and makes the version current once the image is ready', async ({ abortSignal }) => {
		// Arrange
		const { images, hold } = heldImages()
		const { engine, deployment, root } = await openEngine(images, abortSignal)
		const first = await deployTestApp(deployment, hello)
		const build = hold()
		const folder = await builtApp(other)
		const deploying = withPackedApp(folder, (tarball) => deployment.deploy(tarball, abortSignal), abortSignal)
		await vi.waitFor(() => {
			expect(deployment.building()).toBeDefined()
		})

		// Act
		const whileBuilding = await engine.startRun({ ...userRun('hello'), abortSignal }).catch((error: unknown) => error)
		const currentWhileBuilding = deployment.current()
		build.resolve({ image: 'host', cpus: 2, memoryMb: 1024 })
		const second = await deploying

		// Assert
		expect(whileBuilding).toMatchObject({
			code: 'unavailable',
			message: 'The sandbox image is being built for a deploy: runs start and continue again once it is ready.',
		})
		expect(currentWhileBuilding).toEqual(first)
		expect(deployment.current()).toEqual(second)
		expect(second.sandbox).toEqual({ image: 'host', cpus: 2, memoryMb: 1024 })
		expect(existsSync(path.join(root, second.version, sandboxFile))).toBe(true)
		expect(deployment.building()).toBeUndefined()
		await expect(engine.startRun({ ...userRun('hello'), abortSignal })).resolves.toMatchObject({ app: { sandbox: second.sandbox } })
	})

	test('keeps the current version when the image fails to build', async ({ abortSignal }) => {
		// Arrange
		const { images, hold } = heldImages()
		const { deployment } = await openEngine(images, abortSignal)
		const first = await deployTestApp(deployment, hello)
		const build = hold()
		const folder = await builtApp(other)
		const deploying = withPackedApp(folder, (tarball) => deployment.deploy(tarball, abortSignal), abortSignal)

		// Act
		build.resolve(new Error('RUN apt-get install failed.'))

		// Assert
		await expect(deploying).rejects.toThrow('RUN apt-get install failed.')
		expect(deployment.current()).toEqual(first)
	})
})
