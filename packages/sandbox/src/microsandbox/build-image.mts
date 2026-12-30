import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { imageStartOf } from '@mesh-flow/sandbox-image'
import { Image, Sandbox as MicrosandboxSdkSandbox, type MountBuilder } from 'microsandbox'
import { abortable } from '../abortable.mts'
import type { BackendLifetime } from '../backend-lifetime.mts'
import { buildBase } from '../image-build/build-base.mts'
import { buildFromDockerfile, type BuildSandbox } from '../image-build/build-from-dockerfile.mts'
import { buildContextMount, buildOutputMount } from '../image-build/build-mounts.mts'
import { failedCommandMessage } from '../image-build/failed-command.mts'
import { readDockerfileAt } from '../image-build/read-dockerfile-at.mts'
import { messageOf } from '../message-of.mts'
import type { BackendImageBuild } from '../sandbox-backend.mts'
import { hasImage } from './has-image.mts'
import { removeImageIfThere } from './remove-image.mts'
import { allSandboxes, removeSandbox, removeSandboxAndSnapshots } from './vms.mts'

/** The SDK's mount builder, which its sandbox builder types loosely. */
type Mount = InstanceType<typeof MountBuilder>

/** What a build VM is named before its random part: never a sandbox id, so the backend's `list` leaves it out. */
const buildVmPrefix = 'mesh-flow-build-'

/** The folder in a VM's root that microsandbox's own agent keeps its files in, and may write in at any time. */
const guestFolder = '/.msb'

/** How many random bytes name a build VM after its prefix. */
const buildIdBytes = 6

/**
 * Builds a Dockerfile in a microVM of its base image, pulled from its registry as any image is.
 * microsandbox sends every connection out of the VM to the build proxy, so a `RUN` can install
 * software, and reaches only what the proxy lets through: the proxy goes by the name a connection
 * sends in its TLS ClientHello or HTTP `Host`, not by the address the VM resolved. The result is
 * packed from inside the VM, into a folder of the host's it has mounted.
 */
export function buildImageOnMicrosandbox(lifetime: BackendLifetime, build: BackendImageBuild): Promise<void> {
	// Kept, so closing the backend waits for the build to stop and remove its sandbox.
	return lifetime.keep(buildOnMicrosandbox(lifetime, build))
}

/** The build itself, which {@link buildImageOnMicrosandbox} keeps for the backend's close to wait for. */
async function buildOnMicrosandbox(lifetime: BackendLifetime, build: BackendImageBuild): Promise<void> {
	const abortSignal = lifetime.bind(build.abortSignal)
	const dockerfile = await readDockerfileAt(build.dockerfile, abortSignal)
	const outputFolder = await mkdtemp(`${build.archive}.output-`)
	const name = `${buildVmPrefix}${randomBytes(buildIdBytes).toString('hex')}`
	const { image: base, pinnedByBuild } = buildBase(dockerfile.base, build.baseDigest)
	let pulledByBuild = false
	let starting: Promise<unknown> = Promise.resolve()
	try {
		await removeLeftOverBuilds(lifetime, build.log, abortSignal)
		// One that's there already may be another's, such as an app that names this very image.
		pulledByBuild = pinnedByBuild && !(await hasImage(base, lifetime, abortSignal))
		build.log(`Pulling ${base}.`)
		// Tracked before it's created, so closing the backend removes it even while a step runs.
		lifetime.track(name, (removeAbortSignal) => abortable(lifetime.keep(removeSandboxAndSnapshots(name)), removeAbortSignal))
		const creating = lifetime.keep(
			MicrosandboxSdkSandbox.builder(name)
				.image(base)
				.cpus(build.cpus)
				.memory(build.memoryMb)
				.volume(buildContextMount, (mount: Mount) => mount.bind(path.resolve(build.context)).readonly())
				.volume(buildOutputMount, (mount: Mount) => mount.bind(outputFolder))
				// Every connection out of the VM goes to the build proxy, as a CONNECT to the address it was for.
				.proxy((proxy) => proxy.httpConnect(build.proxy.address))
				.create(),
		)
		starting = creating
		// One that's created after the build was aborted is removed once it's there.
		const vm = await abortable(creating, abortSignal, (late) => lifetime.keep(removeSandbox(late)))
		const { config } = await abortable(Image.inspect(base), abortSignal)
		const sandbox: BuildSandbox = {
			base: imageStartOf({ environment: config?.env, workingDirectory: config?.workingDir, user: config?.user }),
			outputFolder,
			backendFolders: [guestFolder],
			run: async (command, runAbortSignal) => {
				const [program, ...commandArguments] = command.command
				if (program === undefined) throw new Error('A build command needs a program.')
				const result = await abortable(
					lifetime.keep(
						vm.execWith(program, (options) =>
							options
								.args(commandArguments)
								.envs({ ...command.environment })
								.cwd(command.workingDirectory)
								.user(`${String(command.userId)}:${String(command.groupId)}`),
						),
					),
					lifetime.bind(runAbortSignal),
				)
				const written = `${result.stdout()}${result.stderr()}`
				if (result.code !== 0) throw new Error(failedCommandMessage(result.code, written))
				return { output: written }
			},
		}
		await buildFromDockerfile({
			dockerfile,
			sandbox,
			context: build.context,
			archive: build.archive,
			log: build.log,
			...(build.progress === undefined ? {} : { progress: build.progress }),
			abortSignal,
		})
	} finally {
		// The SDK goes on with a pull and a start after an abort, so there is something to remove only
		// once that's over. The build's caller doesn't wait for it, and a close goes on without it.
		await Promise.allSettled([abortable(starting, lifetime.closing)])
		lifetime.untrack(name)
		await lifetime.keep(removeSandboxAndSnapshots(name)).catch((error: unknown) => {
			build.log(`Removing the build VM ${name} failed: ${messageOf(error)}`)
		})
		if (pulledByBuild) {
			await removeImageIfThere(base, lifetime, lifetime.closing).catch((error: unknown) => {
				// Once the backend closes, the removal goes on and the close waits for it.
				if (!lifetime.closing.aborted) build.log(`Removing the base image ${base} failed: ${messageOf(error)}`)
			})
		}
		await rm(outputFolder, { recursive: true, force: true })
	}
}

/**
 * Removes the build VMs a build left when the engine stopped halfway: the backend builds one image
 * at a time. They're found by name among all of the user's microsandbox VMs, so two engines that
 * build on microsandbox as the same user take each other's. One that can't be removed is reported,
 * and doesn't stop the build.
 */
async function removeLeftOverBuilds(lifetime: BackendLifetime, log: (line: string) => void, abortSignal: AbortSignal): Promise<void> {
	const leftOver = (await abortable(allSandboxes(), abortSignal)).filter((handle) => handle.name.startsWith(buildVmPrefix))
	for (const { name } of leftOver) {
		await abortable(lifetime.keep(removeSandboxAndSnapshots(name)), abortSignal).catch((error: unknown) => {
			abortSignal.throwIfAborted()
			log(`Removing the build VM ${name}, which is over, failed: ${messageOf(error)}`)
		})
	}
}
