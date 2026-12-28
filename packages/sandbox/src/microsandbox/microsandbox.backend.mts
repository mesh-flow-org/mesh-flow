import { Image, ImageNotFoundError, Sandbox as MicrosandboxSdkSandbox } from 'microsandbox'
import { abortable } from '../abortable.mts'
import { assertPausedBy } from '../backend-mismatch-error.mts'
import { BackendLifetime } from '../backend-lifetime.mts'
import { isBuiltImage } from '../built-image.mts'
import { PausedSandbox } from '../paused-sandbox.mts'
import type { HeldSandbox, SandboxBackend } from '../sandbox-backend.mts'
import { assertSandboxId, isSandboxId, newSandboxId } from '../sandbox-id.mts'
import type { Sandbox } from '../sandbox.mts'
import { SandboxSpecification } from '../sandbox-specification.mts'
import { buildImageOnMicrosandbox } from './build-image.mts'
import { MicrosandboxSandbox } from './microsandbox.sandbox.mts'
import { noNetwork } from './no-network.mts'
import { ownedSnapshots } from './snapshots.mts'
import { allSandboxes, removeSandbox, removeSandboxAndSnapshots } from './vms.mts'

/**
 * The local backend with a hypervisor: microVMs through the `microsandbox` npm package, with no
 * daemon. VMs and snapshots live under `~/.microsandbox`. VMs have no network, only loopback, but
 * the VM that builds a Dockerfile without Docker or Podman has, so its `RUN` steps can install software.
 */
export function microsandboxBackend(): SandboxBackend {
	const lifetime = new BackendLifetime()
	/**
	 * The last import or removal asked for on each image, while it hasn't settled. What happens to
	 * one image happens in the order it was asked for, so an import and a removal never cross, and
	 * an import after an import finds the image there.
	 */
	const lastWork = new Map<string, Promise<void>>()

	/**
	 * The SDK takes no signals: a create or restore keeps going after an abort. `close` waits for
	 * it, and a VM that arrives too late is removed.
	 */
	async function start(
		starting: Promise<MicrosandboxSdkSandbox>,
		specification: SandboxSpecification,
		bound: AbortSignal,
	): Promise<Sandbox> {
		const discard = (late: MicrosandboxSdkSandbox) => lifetime.keep(removeSandbox(late))
		const sandbox = await abortable(lifetime.keep(starting), bound, discard)
		return new MicrosandboxSandbox(sandbox, specification, lifetime)
	}

	/**
	 * Runs `work` on an image after what was asked for on it before, kept for close. Work whose
	 * caller has stopped waiting by its turn doesn't start.
	 */
	function queue(reference: string, abortSignal: AbortSignal, work: () => Promise<void>): Promise<void> {
		const before = lastWork.get(reference) ?? Promise.resolve()
		const queued = lifetime.keep(
			before
				.catch(() => undefined)
				.then(() => {
					abortSignal.throwIfAborted()
					return work()
				}),
		)
		lastWork.set(reference, queued)
		const forget = () => {
			if (lastWork.get(reference) === queued) lastWork.delete(reference)
		}
		queued.then(forget, forget)
		return queued
	}

	async function hasImage(reference: string, abortSignal: AbortSignal): Promise<boolean> {
		const images = await abortable(lifetime.keep(Image.list()), lifetime.bind(abortSignal))
		return images.some((image) => sameReference(image.reference, reference))
	}

	return {
		name: 'microsandbox',

		async create(input: SandboxSpecification, abortSignal: AbortSignal): Promise<Sandbox> {
			// Before the SDK call: once that starts, a VM can come of it.
			const bound = lifetime.bind(abortSignal)
			const specification = SandboxSpecification.parse(input)
			const builder = MicrosandboxSdkSandbox.builder(newSandboxId())
				.image(specification.image)
				.cpus(specification.cpus)
				.memory(specification.memoryMb)
				.envs({ ...specification.environment })
				.network(noNetwork)
			// An image the engine built is there because it was imported: there is nowhere to pull it from.
			if (isBuiltImage(specification.image)) builder.pullPolicy('never')
			return await start(builder.create(), specification, bound)
		},

		async resume(input: PausedSandbox, abortSignal: AbortSignal): Promise<Sandbox> {
			const paused = PausedSandbox.parse(input)
			assertPausedBy(paused, 'microsandbox')
			const { snapshot } = paused
			if (snapshot === undefined) throw new Error(`The paused sandbox ${paused.id} names no snapshot.`)
			const bound = lifetime.bind(abortSignal)
			return await lifetime.startOnce(paused.id, () => {
				// A full restore needs the CPU and memory settings of the capture.
				const restoring = MicrosandboxSdkSandbox.restore(snapshot)
					.name(paused.id)
					.cpus(paused.specification.cpus)
					.memory(paused.specification.memoryMb)
					.restore()
				return start(restoring, paused.specification, bound)
			})
		},

		async list(abortSignal: AbortSignal): Promise<HeldSandbox[]> {
			const bound = lifetime.bind(abortSignal)
			const running = (await abortable(allSandboxes(), bound)).filter((handle) => isSandboxId(handle.name))
			const held = new Map<string, HeldSandbox>(running.map((handle) => [handle.name, { id: handle.name, state: 'running' }]))
			for (const { id } of await abortable(ownedSnapshots(), bound)) {
				if (!held.has(id)) held.set(id, { id, state: 'paused' })
			}
			return [...held.values()]
		},

		async remove(id: string, abortSignal: AbortSignal): Promise<void> {
			assertSandboxId(id)
			await abortable(lifetime.keep(removeSandboxAndSnapshots(id)), lifetime.bind(abortSignal))
			lifetime.untrack(id)
		},

		async importImage(archive: string, reference: string, abortSignal: AbortSignal): Promise<void> {
			const bound = lifetime.bind(abortSignal)
			await abortable(
				queue(reference, bound, () => loadIfMissing(archive, reference)),
				bound,
			)
		},

		hasImage,

		buildImage: (build) => buildImageOnMicrosandbox(lifetime, build),

		async builtImages(abortSignal: AbortSignal): Promise<readonly string[]> {
			const images = await abortable(lifetime.keep(Image.list()), lifetime.bind(abortSignal))
			return images.flatMap((image) => {
				const reference = builtReferenceOf(image.reference)
				return reference === undefined ? [] : [reference]
			})
		},

		async removeImage(reference: string, abortSignal: AbortSignal): Promise<void> {
			const bound = lifetime.bind(abortSignal)
			await abortable(
				queue(reference, bound, () => removeIfThere(reference)),
				bound,
			)
		},

		close: (abortSignal: AbortSignal) => lifetime.close(abortSignal),
	}
}

/** The built image the SDK's name for an image stands for, which it may write out with a registry in front. */
function builtReferenceOf(listed: string): string | undefined {
	const start = listed.indexOf('localhost/')
	if (start === -1) return undefined
	const reference = listed.slice(start)
	return isBuiltImage(reference) ? reference : undefined
}

/**
 * Loads the image in an OCI archive, unless it's there: a built image is named by what it was built
 * from, so one already here is the same.
 */
async function loadIfMissing(archive: string, reference: string): Promise<void> {
	if ((await Image.list()).some((image) => sameReference(image.reference, reference))) return
	await Image.load(archive, { tag: reference })
}

/** Removes an image when it's there: one already gone, also by a removal at the same time, is fine. */
async function removeIfThere(reference: string): Promise<void> {
	try {
		await Image.remove(reference)
	} catch (error) {
		if (error instanceof ImageNotFoundError) return
		throw error
	}
}

/** Whether the SDK's name for an image is `reference`, which it may write out in full, as `docker.io/library/…` for one on Docker Hub. */
function sameReference(listed: string, reference: string): boolean {
	return listed === reference || listed.endsWith(`/${reference}`)
}
