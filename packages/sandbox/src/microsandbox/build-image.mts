import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { imageStartOf, messageOf } from '@mesh-flow/sandbox-image'
import { Image, Sandbox as MicrosandboxSdkSandbox, type MountBuilder } from 'microsandbox'
import { abortable } from '../abortable.mts'
import type { BackendLifetime } from '../backend-lifetime.mts'
import { namesReference } from '../built-image.mts'
import { buildBase } from '../image-build/build-base.mts'
import { buildContextMount, buildFromDockerfile, buildOutputMount, type BuildSandbox } from '../image-build/build-from-dockerfile.mts'
import { failedCommandMessage } from '../image-build/failed-command.mts'
import { readDockerfileAt } from '../image-build/read-dockerfile-at.mts'
import type { BackendImageBuild } from '../sandbox-backend.mts'
import { removeImageIfThere } from './remove-image.mts'
import { allSandboxes, removeSandbox, removeSandboxAndSnapshots } from './vms.mts'

/** The SDK's mount builder, which its sandbox builder types loosely. */
type Mount = InstanceType<typeof MountBuilder>

/** What a build VM is named before its random part: never a sandbox id, so the backend's `list` leaves it out. */
const buildVmPrefix = 'mesh-flow-build-'

/** How many random bytes name a build VM after its prefix. */
const buildIdBytes = 6

/** How long removing the base image a build pulled may take, once the build is over. */
const cleanupTimeout = duration.of('30s')

/**
 * Builds a Dockerfile in a microVM of its base image, pulled from its registry as any image is. The
 * VM has the network, as a microsandbox VM has by default, so a `RUN` can install software. The
 * result is packed from inside the VM, into a folder of the host's it has mounted.
 */
export function buildImageOnMicrosandbox(lifetime: BackendLifetime, build: BackendImageBuild): Promise<void> {
	// Kept, so closing the backend waits for the build to stop and remove its sandbox.
	return lifetime.keep(buildOnMicrosandbox(lifetime, build))
}

/** Whether the image store has `reference`. */
async function hasImage(reference: string, abortSignal: AbortSignal): Promise<boolean> {
	const images = await abortable(Image.list(), abortSignal)
	return images.some((image) => namesReference(image.reference, reference))
}

/** The build itself, which {@link buildImageOnMicrosandbox} keeps for the backend's close to wait for. */
async function buildOnMicrosandbox(lifetime: BackendLifetime, build: BackendImageBuild): Promise<void> {
	const abortSignal = lifetime.bind(build.abortSignal)
	const dockerfile = await readDockerfileAt(build.dockerfile, abortSignal)
	const outputFolder = await mkdtemp(`${build.archive}.output-`)
	const name = `${buildVmPrefix}${randomBytes(buildIdBytes).toString('hex')}`
	const { image: base, pinnedByBuild } = buildBase(dockerfile.base, build.baseDigest)
	let pulledByBuild = false
	try {
		await removeLeftOverBuilds(lifetime, abortSignal)
		// One that's there already may be another's, such as an app that names this very image.
		pulledByBuild = pinnedByBuild && !(await hasImage(base, abortSignal))
		build.log(`Pulling ${base}.`)
		// Tracked before it's created, so closing the backend removes it even while a step runs.
		lifetime.track(name, (removeAbortSignal) => abortable(lifetime.keep(removeSandboxAndSnapshots(name)), removeAbortSignal))
		const starting = MicrosandboxSdkSandbox.builder(name)
			.image(base)
			.cpus(build.cpus)
			.memory(build.memoryMb)
			.volume(buildContextMount, (mount: Mount) => mount.bind(path.resolve(build.context)).readonly())
			.volume(buildOutputMount, (mount: Mount) => mount.bind(outputFolder))
			.create()
		// One that's created after the build was aborted is removed once it's there.
		const vm = await abortable(lifetime.keep(starting), abortSignal, (late) => lifetime.keep(removeSandbox(late)))
		const { config } = await abortable(Image.inspect(base), abortSignal)
		const sandbox: BuildSandbox = {
			base: imageStartOf({ environment: config?.env, workingDirectory: config?.workingDir, user: config?.user }),
			outputFolder,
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
			beforePack: () => Promise.resolve(),
		}
		await buildFromDockerfile({ dockerfile, sandbox, archive: build.archive, log: build.log, abortSignal })
	} finally {
		lifetime.untrack(name)
		await lifetime.keep(removeSandboxAndSnapshots(name)).catch((error: unknown) => {
			build.log(`Removing the build VM ${name} failed: ${messageOf(error)}`)
		})
		if (pulledByBuild) {
			await lifetime.keep(removeImageIfThere(base, cleanupTimeout.toAbortSignal())).catch((error: unknown) => {
				build.log(`Removing the base image ${base} failed: ${messageOf(error)}`)
			})
		}
		await rm(outputFolder, { recursive: true, force: true })
	}
}

/**
 * Removes the build VMs a build left when the engine stopped halfway: the backend builds one image
 * at a time. They're found by name among all of the user's microsandbox VMs, so two engines that
 * build on microsandbox as the same user take each other's.
 */
async function removeLeftOverBuilds(lifetime: BackendLifetime, abortSignal: AbortSignal): Promise<void> {
	const leftOver = (await abortable(allSandboxes(), abortSignal)).filter((handle) => handle.name.startsWith(buildVmPrefix))
	for (const handle of leftOver) await abortable(lifetime.keep(removeSandboxAndSnapshots(handle.name)), abortSignal)
}
