import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { Image, Sandbox as MicrosandboxSdkSandbox, type MountBuilder } from 'microsandbox'
import { abortable } from '../abortable.mts'
import type { BackendLifetime } from '../backend-lifetime.mts'
import {
	buildContextMount,
	buildFromDockerfile,
	buildOutputMount,
	readDockerfileAt,
	type BuildSandbox,
} from '../image-build/build-from-dockerfile.mts'
import type { BackendImageBuild } from '../sandbox-backend.mts'
import { removeSandbox } from './vms.mts'

/** The SDK's mount builder, which its sandbox builder types loosely. */
type Mount = InstanceType<typeof MountBuilder>

/** How much of a failed step's output its error carries. */
const failedOutputLines = 30

/** What a build VM is named before its random part: never a sandbox id, so the backend's `list` leaves it out. */
export const buildVmPrefix = 'mesh-flow-build-'

/**
 * Builds a Dockerfile in a microVM of its base image, pulled from its registry as any image is. The
 * VM has the network, as a microsandbox VM has by default, so a `RUN` can install software. The
 * result is packed from inside the VM, into a folder of the host's it has mounted.
 */
export async function buildImageOnMicrosandbox(lifetime: BackendLifetime, build: BackendImageBuild): Promise<void> {
	const abortSignal = lifetime.bind(build.abortSignal)
	const dockerfile = await readDockerfileAt(build.dockerfile, abortSignal)
	const output = await mkdtemp(`${build.archive}.output-`)
	let vm: MicrosandboxSdkSandbox | undefined
	try {
		await mkdir(output, { recursive: true })
		build.log(`Pulling ${dockerfile.base}.`)
		const starting = MicrosandboxSdkSandbox.builder(`${buildVmPrefix}${randomBytes(6).toString('hex')}`)
			.image(dockerfile.base)
			.cpus(build.cpus)
			.memory(build.memoryMb)
			.volume(buildContextMount, (mount: Mount) => mount.bind(path.resolve(build.context)).readonly())
			.volume(buildOutputMount, (mount: Mount) => mount.bind(output))
			.create()
		vm = await abortable(lifetime.keep(starting), abortSignal, (late) => lifetime.keep(removeSandbox(late)))
		const started = vm
		const { config } = await abortable(Image.inspect(dockerfile.base), abortSignal)
		const sandbox: BuildSandbox = {
			base: { environment: config?.env ?? [], workingDirectory: config?.workingDir ?? '/' },
			output,
			run: async (command, runAbortSignal) => {
				const [program = 'true', ...commandArguments] = command.command
				const result = await abortable(
					lifetime.keep(
						started.execWith(program, (options) =>
							options
								.args(commandArguments)
								.envs({ ...command.environment })
								.cwd(command.workingDirectory)
								.user(`${String(command.uid)}:${String(command.gid)}`),
						),
					),
					lifetime.bind(runAbortSignal),
				)
				const written = `${result.stdout()}${result.stderr()}`
				if (result.code !== 0) {
					const end = written.trimEnd().split('\n').slice(-failedOutputLines).join('\n')
					throw new Error(`it exited with ${String(result.code)}${end === '' ? '.' : `:\n${end}`}`)
				}
				return { output: written }
			},
			beforePack: () => Promise.resolve(),
		}
		await buildFromDockerfile({ dockerfile, sandbox, archive: build.archive, log: build.log, abortSignal })
	} finally {
		if (vm !== undefined) await lifetime.keep(removeSandbox(vm)).catch(() => undefined)
		await rm(output, { recursive: true, force: true })
	}
}
