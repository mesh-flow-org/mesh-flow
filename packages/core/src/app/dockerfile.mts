import path from 'node:path'
import { uniqueRegistries, type DockerfileSandboxDescription, type PackageRegistry } from '@mesh-flow/protocol'
import { defaultCpus, defaultMemoryMb } from './sandbox-defaults.mts'

/** The sandbox of {@link dockerfile}: a Dockerfile in the app's repository and what the sandbox may use. */
export interface DockerfileOptions {
	/**
	 * The Dockerfile, relative to the app's folder (where its `package.json` is) and in it, such as
	 * `./Dockerfile` or `./sandbox/Dockerfile`. Its image needs Node.js 26 or newer.
	 */
	readonly path: string
	/** The folder its `COPY` steps copy from, relative to the app's folder, such as `./`. Default: the Dockerfile's folder. */
	readonly context?: string
	/** The CPUs the sandbox gets. Default: 2. */
	readonly cpus?: number
	/** The sandbox's memory, in MB. Default: 2048. */
	readonly memoryMb?: number
	/**
	 * The package registries a run restores from, as for `image`: public ones, such as
	 * `nugetOrg` from `@mesh-flow/toolchain-dotnet`, and a connector's own. Default: none.
	 */
	readonly registries?: readonly PackageRegistry[]
}

/**
 * Runs the app in a sandbox built from a Dockerfile in its repository, so no image has to be pushed
 * to a registry first. `mesh-flow build` checks the Dockerfile and packs it with the files its
 * `COPY` steps take; the engine builds the image when the app is deployed, and again only when
 * those files or the base image change.
 *
 * The Dockerfile is for installing software, and keeps to what every sandbox backend builds the
 * same: one `FROM`, then `RUN`, `COPY`, `WORKDIR`, `USER`, `ENV` and `ARG`, without flags or
 * heredocs. It gets no build arguments and no secrets. The sandbox itself has no network, as with
 * `image`: package managers restore through the gateway from the registries listed here.
 *
 * ```ts
 * import { nugetOrg } from '@mesh-flow/toolchain-dotnet'
 *
 * export default defineMeshFlow({
 * 	sandbox: dockerfile({
 * 		path: './Dockerfile',
 * 		memoryMb: 4096,
 * 		registries: [nugetOrg],
 * 	}),
 * 	workflows: [
 * 		userTrigger(develop),
 * 	],
 * })
 * ```
 */
export function dockerfile(options: DockerfileOptions): DockerfileSandboxDescription {
	const dockerfilePath = appRelative(options.path, 'path')
	const context = options.context === undefined ? path.posix.dirname(dockerfilePath) : appRelative(options.context, 'context')
	return Object.freeze({
		dockerfile: Object.freeze({ path: dockerfilePath, context }),
		cpus: options.cpus ?? defaultCpus,
		memoryMb: options.memoryMb ?? defaultMemoryMb,
		registries: Object.freeze(uniqueRegistries(options.registries ?? [])),
	})
}

/** How a path relative to the app's folder starts: `./`, or `.` alone for the folder itself. */
const appRelativeStart = /^\.(\/|$)/

/**
 * `relative` as a path in the app's folder, with `/` between folders, from one written as such:
 * starting with `./`, so it reads as a path. Throws for any other, and for one that leaves the
 * folder: the Dockerfile and its files are packed with the app, built from what's in git.
 */
function appRelative(relative: string, optionName: string): string {
	if (!appRelativeStart.test(relative)) {
		throw new Error(`dockerfile's ${optionName} starts with ./, as a path relative to the app's folder: ${relative}`)
	}
	if (relative.includes('\\')) throw new Error(`dockerfile's ${optionName} has / between folders, also on Windows: ${relative}`)
	// Without a / at the end, so `./` is `.` and `./sandbox/` is `sandbox`.
	const normalized = path.posix.normalize(relative).replace(/(?<=.)\/+$/, '')
	if (normalized === '..' || normalized.startsWith('../')) {
		throw new Error(`dockerfile's ${optionName} has to be in the app's folder: ${relative}`)
	}
	return normalized
}
