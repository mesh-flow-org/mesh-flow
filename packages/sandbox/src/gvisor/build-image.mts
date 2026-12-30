import { randomBytes } from 'node:crypto'
import { access, mkdir, readdir } from 'node:fs/promises'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { forwarderAddress, forwarderBinary, proxyEnvironment } from '@mesh-flow/sandbox-image'
import type { BackendLifetime } from '../backend-lifetime.mts'
import { buildBase } from '../image-build/build-base.mts'
import { buildFromDockerfile, type BuildSandbox } from '../image-build/build-from-dockerfile.mts'
import { buildContextMount, buildOutputMount, forwarderMount, proxySocketMount } from '../image-build/build-mounts.mts'
import { failedCommandMessage } from '../image-build/failed-command.mts'
import { readDockerfileAt } from '../image-build/read-dockerfile-at.mts'
import { messageOf } from '../message-of.mts'
import type { BackendImageBuild } from '../sandbox-backend.mts'
import { writeBundle } from './bundle.mts'
import type { Layout } from './layout.mts'
import { removeFolder } from './remove-folder.mts'
import { prepareRootfs, type RootfsCache } from './rootfs.mts'
import { runsc, runscOrThrow, tailOf, type RunscConfig } from './runsc.mts'

/** What a gVisor build works with: the backend's own runsc, folders and images. */
export interface GvisorBuildBackend {
	readonly config: RunscConfig
	readonly layout: Layout
	readonly images: RootfsCache
	readonly lifetime: BackendLifetime
}

/** How long removing a build's container and folder may take, once the build is over. */
const cleanupTimeout = duration.of('30s')

/** An init that does nothing and keeps running, so the container stays up for every step. */
const buildInit = ['sh', '-c', 'while :; do sleep 3600; done']

/** How long the forwarder may take to listen, once started. */
const forwarderStartTimeout = duration.of('10s')

/** How a build runs a command in its container. */
interface ExecOptions {
	/** Stops the command. Default: what stops the build. */
	readonly execAbortSignal?: AbortSignal
	/** Where runsc writes the command's output: a file, so it outlives a detached command. */
	readonly logFile?: string
}

/** The folder a base image the build pulls for itself is unpacked in, in the build's own. */
const baseFolder = 'base'

/** How many random bytes name a build's container. */
const buildIdBytes = 6

/** What a build's container name starts with, before its random bytes. */
const buildContainerPrefix = 'build-'

/**
 * Builds a Dockerfile in a gVisor container of its base image, pulled from Docker Hub as any image
 * is. The container has no network: a `RUN` reaches the build proxy through the forwarder, which
 * listens on the container's loopback and forwards to the proxy's Unix socket, mounted in. So a
 * `RUN` can install software, and reaches only what the proxy lets through. Its writes stay in
 * gVisor's overlay, so the shared base image is never changed, and the result is packed from
 * inside the container.
 */
export function buildImageOnGvisor(backend: GvisorBuildBackend, build: BackendImageBuild): Promise<void> {
	// Kept, so closing the backend waits for the build to stop and remove its sandbox.
	return backend.lifetime.keep(buildOnGvisor(backend, build))
}

/** The build itself, which {@link buildImageOnGvisor} keeps for the backend's close to wait for. */
async function buildOnGvisor(backend: GvisorBuildBackend, build: BackendImageBuild): Promise<void> {
	const { config, layout, images, lifetime } = backend
	const abortSignal = lifetime.bind(build.abortSignal)
	const forwarder = await forwarderOrThrow()
	const dockerfile = await readDockerfileAt(build.dockerfile, abortSignal)
	const id = `${buildContainerPrefix}${randomBytes(buildIdBytes).toString('hex')}`
	const directory = path.join(layout.builds, id)
	const outputFolder = path.join(directory, 'output')
	const { image: base, pinnedByBuild } = buildBase(dockerfile.base, build.baseDigest)
	try {
		await removeLeftOverBuilds(config, layout, build.log, abortSignal)
		build.log(`Pulling ${base}.`)
		// A pull the build pinned goes in the build's own folder, and with it: in the images' folder, a
		// sandbox of an app that names this very image could come to run on it meanwhile.
		const isShared = !pinnedByBuild || (await images.has(base, abortSignal))
		const rootfs = isShared ? await images.get(base, abortSignal) : await prepareRootfs(path.join(directory, baseFolder), base, abortSignal)
		await mkdir(outputFolder, { recursive: true })
		const bundle = path.join(directory, 'bundle')
		await writeBundle(bundle, {
			rootfs,
			init: buildInit,
			environment: {},
			cpus: build.cpus,
			memoryMb: build.memoryMb,
			mounts: [
				{ source: path.resolve(build.context), destination: buildContextMount, readOnly: true },
				{ source: outputFolder, destination: buildOutputMount, readOnly: false },
				{ source: forwarder, destination: forwarderMount, readOnly: true },
				{ source: path.dirname(build.proxy.socket), destination: proxySocketMount, readOnly: true },
			],
		})
		// Tracked before it starts, so closing the backend removes it even while a step runs.
		lifetime.track(id, (removeAbortSignal) => removeBuild(config, id, directory, removeAbortSignal))
		await runscOrThrow(config, ['run', '--detach', `--bundle=${bundle}`, id], {
			abortSignal,
			hostSockets: true,
			logFile: path.join(directory, 'init.log'),
		})
		const execInBuild = async (
			flags: readonly string[],
			command: readonly string[],
			{ execAbortSignal = abortSignal, logFile }: ExecOptions = {},
		) => {
			const result = await runsc(config, ['exec', ...flags, id, ...command], {
				abortSignal: execAbortSignal,
				hostSockets: true,
				...(logFile === undefined ? {} : { logFile }),
			})
			const output = `${result.stdout}${result.stderr}`
			if (result.exitCode !== 0) throw new Error(failedCommandMessage(result.exitCode, logFile === undefined ? output : tailOf(logFile)))
			return { output }
		}
		const asRoot = '--user=0:0'
		const proxySocket = path.posix.join(proxySocketMount, path.basename(build.proxy.socket))
		const forwarderLog = path.join(directory, 'forwarder.log')
		await execInBuild([asRoot, '--detach'], [forwarderMount, forwarderAddress, proxySocket], { logFile: forwarderLog })
		// The forwarder takes its timeout as a Go duration, which whole milliseconds are.
		await execInBuild([asRoot], [forwarderMount, '-wait', forwarderAddress, `${String(forwarderStartTimeout.to('ms'))}ms`]).catch(
			(error: unknown) => {
				// Why it doesn't listen is in its own log, which goes with the build's folder.
				throw new Error(`The build's forwarder didn't start: ${messageOf(error)}\n${tailOf(forwarderLog)}`, { cause: error })
			},
		)
		const proxyVariables = proxyEnvironment()
		const sandbox: BuildSandbox = {
			base: rootfs,
			outputFolder,
			backendFolders: [],
			run: async (command, runAbortSignal) => {
				const flags = [
					`--user=${String(command.userId)}:${String(command.groupId)}`,
					`--cwd=${command.workingDirectory}`,
					// The proxy variables come last, so a step's own ENV can't point it around the proxy.
					...Object.entries({ ...command.environment, ...(command.network ? proxyVariables : {}) }).map(
						([name, value]) => `--env=${name}=${value}`,
					),
				]
				return await execInBuild(flags, command.command, { execAbortSignal: lifetime.bind(runAbortSignal) })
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
		lifetime.untrack(id)
		await lifetime.keep(removeBuild(config, id, directory, cleanupTimeout.toAbortSignal())).catch((error: unknown) => {
			build.log(`Removing the build ${id} failed: ${messageOf(error)}`)
		})
	}
}

/**
 * Removes what a build left when the engine stopped halfway: the backend builds one image at a time.
 * What can't be removed, such as paths a `RUN` made too long, is reported and only takes up space.
 */
export async function removeLeftOverBuilds(
	config: RunscConfig,
	layout: Layout,
	log: (line: string) => void,
	abortSignal: AbortSignal,
): Promise<void> {
	const leftOverIds = await readdir(layout.builds).catch(() => [])
	for (const id of leftOverIds) {
		await removeBuild(config, id, path.join(layout.builds, id), abortSignal).catch((error: unknown) => {
			abortSignal.throwIfAborted()
			log(`Removing the build ${id}, which is over, failed: ${messageOf(error)}`)
		})
	}
}

/** Removes the build's container, whether or not it still runs, and its folder. */
async function removeBuild(config: RunscConfig, id: string, directory: string, abortSignal: AbortSignal): Promise<void> {
	await runsc(config, ['kill', id, 'KILL'], { abortSignal })
	await runsc(config, ['delete', '--force', id], { abortSignal })
	await removeFolder(directory)
}

/**
 * The forwarder's binary for this machine, or an error that says how to build it: a checkout that
 * hasn't built @mesh-flow/sandbox-image has none, and a published package has.
 */
async function forwarderOrThrow(): Promise<string> {
	const forwarder = forwarderBinary()
	try {
		await access(forwarder)
		return forwarder
	} catch {
		throw new Error(`There is no build forwarder at ${forwarder}: build it with pnpm --filter @mesh-flow/sandbox-image build:forwarder.`)
	}
}
