import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { messageOf } from '@mesh-flow/sandbox-image'
import type { BackendLifetime } from '../backend-lifetime.mts'
import { buildBase } from '../image-build/build-base.mts'
import { buildContextMount, buildFromDockerfile, buildOutputMount, type BuildSandbox } from '../image-build/build-from-dockerfile.mts'
import { shell } from '../image-build/build-shell.mts'
import { failedCommandMessage } from '../image-build/failed-command.mts'
import { readDockerfileAt } from '../image-build/read-dockerfile-at.mts'
import type { BackendImageBuild } from '../sandbox-backend.mts'
import { writeBundle } from './bundle.mts'
import type { Layout } from './layout.mts'
import { imageMarker, type RootfsCache } from './rootfs.mts'
import { runsc, runscOrThrow, type RunscConfig } from './runsc.mts'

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

/** Where the build keeps the base image's `/etc/resolv.conf` and `/etc/hosts` while it uses the host's. */
const savedNetworkFiles = '/.mesh-flow-build-saved'

/** How many random bytes name a build's container. */
const buildIdBytes = 6

/**
 * Builds a Dockerfile in a gVisor container of its base image, pulled from Docker Hub as any image
 * is. The container shares the host's network, as `runsc --network=host`, so a `RUN` can install
 * software; it can also reach the host's own ports. Its writes stay in gVisor's overlay, so the
 * shared base image is never changed, and the result is packed from inside the container.
 */
export function buildImageOnGvisor(backend: GvisorBuildBackend, build: BackendImageBuild): Promise<void> {
	// Kept, so closing the backend waits for the build to stop and remove its sandbox.
	return backend.lifetime.keep(buildOnGvisor(backend, build))
}

/** The build itself, which {@link buildImageOnGvisor} keeps for the backend's close to wait for. */
async function buildOnGvisor(backend: GvisorBuildBackend, build: BackendImageBuild): Promise<void> {
	const { config, layout, images, lifetime } = backend
	const abortSignal = lifetime.bind(build.abortSignal)
	const dockerfile = await readDockerfileAt(build.dockerfile, abortSignal)
	const id = `build-${randomBytes(buildIdBytes).toString('hex')}`
	const directory = path.join(layout.builds, id)
	const outputFolder = path.join(directory, 'output')
	const { image: base, pinnedByBuild } = buildBase(dockerfile.base, build.baseDigest)
	let pulledByBuild = false
	try {
		await removeLeftOverBuilds(config, layout, abortSignal)
		// One that's there already may be another's, such as an app that names this very image.
		pulledByBuild = pinnedByBuild && !(await images.has(base, abortSignal))
		build.log(`Pulling ${base}.`)
		const rootfs = await images.get(base, abortSignal)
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
			],
			hostNetwork: true,
		})
		// Tracked before it starts, so closing the backend removes it even while a step runs.
		lifetime.track(id, (removeAbortSignal) => removeBuild(config, id, directory, removeAbortSignal))
		await runscOrThrow(config, ['run', '--detach', `--bundle=${bundle}`, id], {
			abortSignal,
			network: 'host',
			logFile: path.join(directory, 'init.log'),
		})
		const asRoot = async (command: readonly string[], input?: string) => {
			const result = await runsc(config, ['exec', '--user=0:0', id, ...command], {
				abortSignal,
				network: 'host',
				...(input === undefined ? {} : { input }),
			})
			if (result.exitCode !== 0) throw new Error(failedCommandMessage(result.exitCode, `${result.stdout}${result.stderr}`))
		}
		const hostFile = (file: string) => readFile(file, { encoding: 'utf8', signal: abortSignal })
		// The host's, so names resolve as they do on the host, and the base image's back before it's packed.
		await asRoot([...shell, saveNetworkFilesScript])
		await asRoot([...shell, 'rm -f /etc/resolv.conf && cat > /etc/resolv.conf'], await hostFile('/etc/resolv.conf'))
		await asRoot([...shell, 'rm -f /etc/hosts && cat > /etc/hosts'], await hostFile('/etc/hosts'))
		const sandbox: BuildSandbox = {
			base: rootfs,
			outputFolder,
			run: async (command, runAbortSignal) => {
				const flags = [
					`--user=${String(command.userId)}:${String(command.groupId)}`,
					`--cwd=${command.workingDirectory}`,
					...Object.entries(command.environment).map(([name, value]) => `--env=${name}=${value}`),
				]
				const result = await runsc(config, ['exec', ...flags, id, ...command.command], {
					abortSignal: lifetime.bind(runAbortSignal),
					network: 'host',
				})
				const written = `${result.stdout}${result.stderr}`
				if (result.exitCode !== 0) throw new Error(failedCommandMessage(result.exitCode, written))
				return { output: written }
			},
			beforePack: () => asRoot([...shell, beforePackScript]),
		}
		await buildFromDockerfile({ dockerfile, sandbox, archive: build.archive, log: build.log, abortSignal })
	} finally {
		lifetime.untrack(id)
		await lifetime.keep(removeBuild(config, id, directory, cleanupTimeout.toAbortSignal())).catch((error: unknown) => {
			build.log(`Removing the build ${id} failed: ${messageOf(error)}`)
		})
		if (pulledByBuild) {
			await lifetime.keep(images.remove(base, cleanupTimeout.toAbortSignal())).catch((error: unknown) => {
				build.log(`Removing the base image ${base} failed: ${messageOf(error)}`)
			})
		}
	}
}

/** Keeps the base image's network files, whichever of them it has, also when one is a link. */
const saveNetworkFilesScript = `mkdir -p ${savedNetworkFiles}
for file in resolv.conf hosts; do
	if [ -e /etc/$file ] || [ -L /etc/$file ]; then cp -a /etc/$file ${savedNetworkFiles}/; fi
done`

/**
 * Puts the base image's network files back, and takes away the image marker the base image's root
 * filesystem has here, before the root filesystem is packed.
 */
const beforePackScript = `rm -f /etc/resolv.conf /etc/hosts
cp -a ${savedNetworkFiles}/. /etc/
rm -rf ${savedNetworkFiles}
rm -f /${imageMarker}`

/** Removes what a build left when the engine stopped halfway: the backend builds one image at a time. */
async function removeLeftOverBuilds(config: RunscConfig, layout: Layout, abortSignal: AbortSignal): Promise<void> {
	const leftOverIds = await readdir(layout.builds).catch(() => [])
	for (const id of leftOverIds) await removeBuild(config, id, path.join(layout.builds, id), abortSignal)
}

/** Removes the build's container, whether or not it still runs, and its folder. */
async function removeBuild(config: RunscConfig, id: string, directory: string, abortSignal: AbortSignal): Promise<void> {
	await runsc(config, ['kill', id, 'KILL'], { abortSignal, network: 'host' })
	await runsc(config, ['delete', '--force', id], { abortSignal, network: 'host' })
	await rm(directory, { recursive: true, force: true })
}
