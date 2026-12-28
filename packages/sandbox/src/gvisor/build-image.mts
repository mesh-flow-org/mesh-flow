import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import type { BackendLifetime } from '../backend-lifetime.mts'
import {
	buildContextMount,
	buildFromDockerfile,
	buildOutputMount,
	readDockerfileAt,
	type BuildSandbox,
} from '../image-build/build-from-dockerfile.mts'
import type { BackendImageBuild } from '../sandbox-backend.mts'
import { writeBundle } from './bundle.mts'
import type { Layout } from './layout.mts'
import type { RootfsCache } from './rootfs.mts'
import { runsc, runscOrThrow, type RunscConfig } from './runsc.mts'

/** What a gVisor build works with: the backend's own runsc, folders and images. */
export interface GvisorBuildContext {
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

/** How much of a failed step's output its error carries. */
const failedOutputLines = 30

/**
 * Builds a Dockerfile in a gVisor container of its base image, pulled from Docker Hub as any image
 * is. The container shares the host's network, as `runsc --network=host`, so a `RUN` can install
 * software; it can also reach the host's own ports. Its writes stay in gVisor's overlay, so the
 * shared base image is never changed, and the result is packed from inside the container.
 */
export async function buildImageOnGvisor(context: GvisorBuildContext, build: BackendImageBuild): Promise<void> {
	const { config, layout, images, lifetime } = context
	const abortSignal = lifetime.bind(build.abortSignal)
	const dockerfile = await readDockerfileAt(build.dockerfile, abortSignal)
	const id = `build-${randomBytes(6).toString('hex')}`
	const directory = path.join(layout.builds, id)
	const output = path.join(directory, 'output')
	const call = (commandArguments: readonly string[], options: { readonly input?: string } = {}) =>
		runsc(config, commandArguments, { abortSignal, network: 'host', ...options })
	try {
		await removeLeftOverBuilds(config, layout, abortSignal)
		build.log(`Pulling ${dockerfile.base}.`)
		const rootfs = await images.get(dockerfile.base, abortSignal)
		await mkdir(output, { recursive: true })
		const bundle = path.join(directory, 'bundle')
		await writeBundle(bundle, {
			rootfs,
			init: buildInit,
			environment: {},
			cpus: build.cpus,
			memoryMb: build.memoryMb,
			mounts: [
				{ source: path.resolve(build.context), destination: buildContextMount, readonly: true },
				{ source: output, destination: buildOutputMount, readonly: false },
			],
			hostNetwork: true,
		})
		await runscOrThrow(config, ['run', '--detach', `--bundle=${bundle}`, id], {
			abortSignal,
			network: 'host',
			logFile: path.join(directory, 'init.log'),
		})
		const asRoot = async (command: readonly string[], input?: string) => {
			const result = await call(['exec', '--user=0:0', id, ...command], input === undefined ? {} : { input })
			if (result.exitCode !== 0) throw new Error(failure(result))
		}
		// The host's, so names resolve as they do on the host, and the base image's back before it's packed.
		await asRoot(['sh', '-c', saveNetworkFilesScript])
		await asRoot(['sh', '-c', 'rm -f /etc/resolv.conf && cat > /etc/resolv.conf'], await readFile('/etc/resolv.conf', 'utf8'))
		await asRoot(['sh', '-c', 'rm -f /etc/hosts && cat > /etc/hosts'], await readFile('/etc/hosts', 'utf8'))
		const sandbox: BuildSandbox = {
			base: rootfs,
			output,
			run: async (command, runAbortSignal) => {
				const flags = [
					`--user=${String(command.uid)}:${String(command.gid)}`,
					`--cwd=${command.workingDirectory}`,
					...Object.entries(command.environment).map(([name, value]) => `--env=${name}=${value}`),
				]
				const result = await runsc(config, ['exec', ...flags, id, ...command.command], {
					abortSignal: lifetime.bind(runAbortSignal),
					network: 'host',
				})
				if (result.exitCode !== 0) throw new Error(failure(result))
				return { output: `${result.stdout}${result.stderr}` }
			},
			beforePack: () => asRoot(['sh', '-c', restoreNetworkFilesScript]),
		}
		await buildFromDockerfile({ dockerfile, sandbox, archive: build.archive, log: build.log, abortSignal })
	} finally {
		await lifetime.keep(removeBuild(config, id, directory, cleanupTimeout.toAbortSignal())).catch((error: unknown) => {
			build.log(`Removing the build ${id} failed: ${error instanceof Error ? error.message : String(error)}`)
		})
	}
}

/** Keeps the base image's network files, whichever of them it has, also when one is a link. */
const saveNetworkFilesScript = `mkdir -p ${savedNetworkFiles}
for file in resolv.conf hosts; do
	if [ -e /etc/$file ] || [ -L /etc/$file ]; then cp -a /etc/$file ${savedNetworkFiles}/; fi
done`

const restoreNetworkFilesScript = `rm -f /etc/resolv.conf /etc/hosts
cp -a ${savedNetworkFiles}/. /etc/
rm -rf ${savedNetworkFiles}`

/** Why a command in the build failed: its exit code and the end of what it wrote. */
function failure(result: { readonly exitCode: number; readonly stdout: string; readonly stderr: string }): string {
	const written = `${result.stdout}${result.stderr}`.trimEnd().split('\n').slice(-failedOutputLines).join('\n')
	return `it exited with ${String(result.exitCode)}${written === '' ? '.' : `:\n${written}`}`
}

/** Removes what a build left when the engine stopped halfway: the backend builds one image at a time. */
async function removeLeftOverBuilds(config: RunscConfig, layout: Layout, abortSignal: AbortSignal): Promise<void> {
	const left = await readdir(layout.builds).catch(() => [])
	for (const id of left) await removeBuild(config, id, path.join(layout.builds, id), abortSignal)
}

/** Removes the build's container, whether or not it still runs, and its folder. */
async function removeBuild(config: RunscConfig, id: string, directory: string, abortSignal: AbortSignal): Promise<void> {
	await runsc(config, ['kill', id, 'KILL'], { abortSignal, network: 'host' })
	await runsc(config, ['delete', '--force', id], { abortSignal, network: 'host' })
	await rm(directory, { recursive: true, force: true })
}
