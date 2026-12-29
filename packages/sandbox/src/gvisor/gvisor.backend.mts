import { existsSync } from 'node:fs'
import { mkdir, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { z } from 'zod'
import { assertPausedBy } from '../backend-mismatch-error.mts'
import { BackendLifetime } from '../backend-lifetime.mts'
import { oneBuildAtATime } from '../image-build/one-build-at-a-time.mts'
import { PausedSandbox } from '../paused-sandbox.mts'
import type { HeldSandbox, SandboxBackend } from '../sandbox-backend.mts'
import { assertSandboxId, isSandboxId, newSandboxId } from '../sandbox-id.mts'
import type { Sandbox } from '../sandbox.mts'
import { SandboxSpecification } from '../sandbox-specification.mts'
import { buildImageOnGvisor } from './build-image.mts'
import { writeBundle } from './bundle.mts'
import { hasCheckpoint, isCheckpointName } from './checkpoint.mts'
import type { GvisorContext } from './gvisor.context.mts'
import { GvisorSandbox } from './gvisor.sandbox.mts'
import { initCommand } from './init.mts'
import { Layout } from './layout.mts'
import { RootfsCache } from './rootfs.mts'
import { runsc, runscOrThrow, type RunscConfig } from './runsc.mts'

export interface GvisorBackendOptions {
	/** Where images, bundles, checkpoints and runsc's state live. Keep it across restarts. */
	readonly directory: string
	/** How to call runsc. Default `['runsc']`; `['sudo', 'runsc']` when the engine isn't root. */
	readonly runsc?: readonly string[]
	/** runsc's platform. Default `systrap`, which needs no KVM. */
	readonly platform?: string
}

const RunscList = z.array(z.object({ id: z.string(), status: z.string() })).nullable()

/** How long cleanup after a failed create or resume may take, once the caller has given up. */
const cleanupTimeout = duration.of('10s')

/**
 * The local backend without a hypervisor: gVisor's `runsc`, Linux only, as root. No Docker: images
 * are pulled from Docker Hub and unpacked by this package, and an image the engine built is
 * unpacked from its OCI archive.
 *
 * Sandboxes have no network (`--network=none`), only loopback. The sandbox that builds a Dockerfile
 * has none either: its `RUN` steps reach the build proxy through a forwarder on its loopback.
 *
 * Unlike E2B, timers inside the sandbox do count paused time here.
 */
export function gvisorBackend(options: GvisorBackendOptions): SandboxBackend {
	const layout = new Layout(options.directory)
	const lifetime = new BackendLifetime()
	const buildTurn = oneBuildAtATime(lifetime)
	const config: RunscConfig = {
		command: options.runsc ?? ['runsc'],
		root: layout.runscRoot,
		...(options.platform === undefined ? {} : { platform: options.platform }),
	}
	const images = new RootfsCache(layout.images, lifetime)

	/** Either runsc call may fail because the container is already gone, which is fine. */
	async function stopContainer(id: string, abortSignal: AbortSignal): Promise<void> {
		await runsc(config, ['kill', id, 'KILL'], { abortSignal })
		await runsc(config, ['delete', '--force', id], { abortSignal })
	}

	async function removeFromDisk(id: string, abortSignal: AbortSignal): Promise<void> {
		await stopContainer(id, abortSignal)
		await rm(layout.sandbox(id).directory, { recursive: true, force: true })
	}

	/** Cleanup after a failed start, which `close` waits for. */
	async function cleanUp(work: (abortSignal: AbortSignal) => Promise<void>): Promise<void> {
		await lifetime.keep(work(cleanupTimeout.toAbortSignal())).catch(() => undefined)
	}

	/** `status` is runsc's, for a container it still has a record of. */
	async function stateOf(id: string, status?: string): Promise<HeldSandbox['state']> {
		if (status === 'running') return 'running'
		// Not running, but with a finished checkpoint: a pause that couldn't delete its container.
		// Without one, it belonged to a sandbox that was running.
		return (await hasCheckpoint(layout.sandbox(id).checkpoints)) ? 'paused' : 'running'
	}

	const context: GvisorContext = { runsc: config, layout, lifetime, remove: removeFromDisk }

	return {
		name: 'gvisor',

		async create(input: SandboxSpecification, abortSignal: AbortSignal): Promise<Sandbox> {
			const specification = SandboxSpecification.parse(input)
			const bound = lifetime.bind(abortSignal)
			const id = newSandboxId()
			const paths = layout.sandbox(id)
			const rootfs = await images.get(specification.image, bound)
			try {
				await mkdir(paths.directory, { recursive: true })
				await writeBundle(paths.bundle, {
					rootfs,
					init: initCommand(),
					environment: { ...specification.environment },
					cpus: specification.cpus,
					memoryMb: specification.memoryMb,
				})
				await runscOrThrow(config, ['run', '--detach', `--bundle=${paths.bundle}`, id], { abortSignal: bound, logFile: paths.log })
			} catch (error) {
				await cleanUp((cleanupAbortSignal) => removeFromDisk(id, cleanupAbortSignal))
				throw error
			}
			return new GvisorSandbox(id, specification, context)
		},

		async resume(input: PausedSandbox, abortSignal: AbortSignal): Promise<Sandbox> {
			const paused = PausedSandbox.parse(input)
			assertPausedBy(paused, 'gvisor')
			assertSandboxId(paused.id)
			if (paused.snapshot === undefined || !isCheckpointName(paused.snapshot)) {
				throw new Error(`The paused sandbox ${paused.id} names no valid checkpoint.`)
			}
			const bound = lifetime.bind(abortSignal)
			const paths = layout.sandbox(paused.id)
			const imagePath = path.join(paths.checkpoints, paused.snapshot)
			if (!existsSync(imagePath)) throw new Error(`The checkpoint of ${paused.id} is gone: ${imagePath}`)
			return lifetime.startOnce(paused.id, async () => {
				try {
					// A pause that couldn't delete its container leaves the record behind.
					await runsc(config, ['delete', '--force', paused.id], { abortSignal: bound })
					// The bundle must be the one the sandbox was created from.
					await runscOrThrow(config, ['restore', '--detach', `--image-path=${imagePath}`, `--bundle=${paths.bundle}`, paused.id], {
						abortSignal: bound,
						logFile: paths.log,
					})
				} catch (error) {
					// The directory stays: its checkpoint is what a retry needs.
					await cleanUp((cleanupAbortSignal) => stopContainer(paused.id, cleanupAbortSignal))
					throw error
				}
				return new GvisorSandbox(paused.id, paused.specification, context)
			})
		},

		async list(abortSignal: AbortSignal): Promise<HeldSandbox[]> {
			const bound = lifetime.bind(abortSignal)
			const output = await runscOrThrow(config, ['list', '--format=json'], { abortSignal: bound })
			const containers = RunscList.parse(JSON.parse(output || 'null')) ?? []
			const held = new Map<string, HeldSandbox>()
			for (const container of containers.filter((candidate) => isSandboxId(candidate.id))) {
				held.set(container.id, { id: container.id, state: await stateOf(container.id, container.status) })
			}
			const directories = existsSync(layout.sandboxes) ? await readdir(layout.sandboxes) : []
			for (const id of directories.filter(isSandboxId)) {
				if (!held.has(id)) held.set(id, { id, state: await stateOf(id) })
			}
			return [...held.values()]
		},

		async remove(id: string, abortSignal: AbortSignal): Promise<void> {
			assertSandboxId(id)
			await removeFromDisk(id, lifetime.bind(abortSignal))
			lifetime.untrack(id)
		},

		async importImage(archive: string, reference: string, abortSignal: AbortSignal): Promise<void> {
			await images.import(archive, reference, lifetime.bind(abortSignal))
		},

		async hasImage(reference: string, abortSignal: AbortSignal): Promise<boolean> {
			return await images.has(reference, lifetime.bind(abortSignal))
		},

		buildImage: (build) => buildTurn(build.abortSignal, () => buildImageOnGvisor({ config, layout, images, lifetime }, build)),

		async builtImages(abortSignal: AbortSignal): Promise<readonly string[]> {
			return await images.built(lifetime.bind(abortSignal))
		},

		async removeImage(reference: string, abortSignal: AbortSignal): Promise<void> {
			await images.remove(reference, lifetime.bind(abortSignal))
		},

		close: (abortSignal: AbortSignal) => lifetime.close(abortSignal),
	}
}
