import path from 'node:path'
import { uniqueRegistries, type BuildNetworkRule, type DockerfileSandboxDescription, type PackageRegistry } from '@mesh-flow/protocol'
import { defaultBuildNetwork } from './default-build-network.mts'
import { defaultCpus, defaultMemoryMb } from './sandbox-defaults.mts'

/** The sandbox of {@link dockerfile}: a Dockerfile in the app's repository and what the sandbox may use. */
export interface DockerfileOptions {
	/**
	 * The Dockerfile, relative to the app's folder (where its `package.json` is), such as `Dockerfile`
	 * or `sandbox/Dockerfile`. Its image needs Node.js 26 or newer.
	 */
	readonly path: string
	/** The folder its `COPY` steps copy from, relative to the app's folder. Default: the Dockerfile's folder. */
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
	/**
	 * The hosts the build's `RUN` steps may reach, as `allow` and `deny` rules, such as
	 * `[allowDebian(), allowNpm(), allow('*.example.org'), deny('legacy.example.org')]`. A deny wins
	 * over an allow. This machine and its local networks are never reached. `[]`: no network for
	 * them at all. Default: the package sources of Debian, Ubuntu and Alpine
	 * (`allowDebian()`, `allowUbuntu()`, `allowAlpine()`).
	 */
	readonly network?: readonly BuildNetworkRule[]
}

/**
 * Runs the app in a sandbox built from a Dockerfile in its repository, so no image has to be pushed
 * to a registry first. `mesh-flow build` checks the Dockerfile and packs it with the files its
 * `COPY` steps take; the engine builds the image when the app is deployed, and again only when
 * those files or the base image change.
 *
 * The Dockerfile is for installing software, and keeps to what every sandbox backend builds the
 * same: one `FROM`, then `RUN`, `COPY`, `WORKDIR`, `USER`, `ENV` and `ARG`, without flags or
 * heredocs. It gets no build arguments and no secrets. Its `RUN` steps reach only the hosts its
 * `network` allows, through the engine's build proxy. The sandbox itself has no network, as with
 * `image`: package managers restore through the gateway from the registries listed here.
 *
 * ```ts
 * import { allowNuget, nugetOrg } from '@mesh-flow/toolchain-dotnet'
 *
 * export default defineMeshFlow({
 * 	sandbox: dockerfile({
 * 		path: 'Dockerfile',
 * 		memoryMb: 4096,
 * 		registries: [nugetOrg],
 * 		network: [
 * 			allowDebian(),
 * 			allowNuget(),
 * 		],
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
		network: Object.freeze([...(options.network ?? defaultBuildNetwork())]),
	})
}

/** A Windows drive, such as `C:`, which no path relative to the app starts with. */
const windowsDrive = /^[a-z]:/i

/** `relative` as a path in the app's folder, with `/` between folders; throws for one outside it. */
function appRelative(relative: string, optionName: string): string {
	if (relative.trim() === '') throw new Error(`dockerfile's ${optionName} is empty: name a path in the app's folder.`)
	const normalized = path.posix.normalize(relative.replaceAll('\\', '/'))
	if (path.posix.isAbsolute(normalized) || windowsDrive.test(normalized) || normalized === '..' || normalized.startsWith('../')) {
		throw new Error(`dockerfile's ${optionName} has to be in the app's folder, relative to it: ${relative}`)
	}
	return normalized
}
