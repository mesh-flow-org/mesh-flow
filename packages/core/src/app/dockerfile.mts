import path from 'node:path'
import { uniqueRegistries, type BuildNetworkRule, type DockerfileSandboxDescription, type PackageRegistry } from '@mesh-flow/protocol'
import { allow, deny } from './build-network.mts'
import { defaultBuildNetwork } from './default-build-network.mts'
import { defaultCpus, defaultMemoryMb } from './sandbox-defaults.mts'

/** How the image of {@link dockerfile} is built. */
export interface DockerfileBuildOptions {
	/**
	 * The folder the Dockerfile's `COPY` steps copy from, relative to the app's folder, such as
	 * `./`. Default: the Dockerfile's folder.
	 */
	readonly context?: string
	/**
	 * The hosts the build's `RUN` steps may reach, as `allow` and `deny` rules, such as
	 * `[allowDebian, allowNpm, allow('*.example.org'), deny('legacy.example.org')]`. A deny wins
	 * over an allow. The engine's machine and its local networks are never reached. `[]`: no network for
	 * them at all. Default: the package sources of Debian, Ubuntu and Alpine
	 * (`allowDebian`, `allowUbuntu`, `allowAlpine`).
	 */
	readonly network?: readonly BuildNetworkRule[]
}

/** The sandbox of {@link dockerfile}: a Dockerfile in the app's repository and what the sandbox may use. */
export interface DockerfileOptions {
	/**
	 * The Dockerfile, relative to the app's folder (where its `package.json` is) and in it, such as
	 * `./Dockerfile` or `./sandbox/Dockerfile`. Its image needs Node.js 26 or newer.
	 */
	readonly path: string
	/** The CPUs the sandbox gets, also while its image is built. Default: 2. */
	readonly cpus?: number
	/** The sandbox's memory, in MB, also while its image is built. Default: 2048. */
	readonly memoryMb?: number
	/**
	 * The package registries a run restores from, as for `image`: public ones, such as
	 * `nugetOrg` from `@mesh-flow/toolchain-dotnet`, and a connector's own. Default: none.
	 */
	readonly registries?: readonly PackageRegistry[]
	/** What only counts while the image is built, not for the runs in it. */
	readonly build?: DockerfileBuildOptions
}

/**
 * Runs the app in a sandbox built from a Dockerfile in its repository, so no image has to be pushed
 * to a registry first. `mesh-flow build` checks the Dockerfile and packs it with the files its
 * `COPY` steps take; the engine builds the image when the app is deployed, and again only when
 * the Dockerfile, those files, the base image or `build.network` change.
 *
 * The Dockerfile is for installing software, and keeps to what every sandbox backend builds the
 * same: one `FROM`, then `RUN`, `COPY`, `WORKDIR`, `USER`, `ENV` and `ARG`, without flags or
 * heredocs. It's passed no build arguments and no secrets. Its `RUN` steps reach only the hosts
 * `build.network` allows, through the engine's build proxy. The sandbox itself has no network, as
 * with `image`: package managers restore through the gateway from the registries listed here.
 *
 * ```ts
 * import { allowNuget, nugetOrg } from '@mesh-flow/toolchain-dotnet'
 *
 * export default defineMeshFlow({
 * 	sandbox: dockerfile({
 * 		path: './Dockerfile',
 * 		memoryMb: 4096,
 * 		registries: [nugetOrg],
 * 		build: {
 * 			network: [
 * 				allowDebian,
 * 				allowNuget,
 * 			],
 * 		},
 * 	}),
 * 	workflows: [
 * 		userTrigger(develop),
 * 	],
 * })
 * ```
 */
export function dockerfile(options: DockerfileOptions): DockerfileSandboxDescription {
	const dockerfilePath = appRelative(options.path, 'path')
	const { context, network = defaultBuildNetwork } = options.build ?? {}
	const contextPath = context === undefined ? path.posix.dirname(dockerfilePath) : appRelative(context, 'build.context')
	return Object.freeze({
		dockerfile: Object.freeze({ path: dockerfilePath, context: contextPath }),
		cpus: options.cpus ?? defaultCpus,
		memoryMb: options.memoryMb ?? defaultMemoryMb,
		registries: Object.freeze(uniqueRegistries(options.registries ?? [])),
		// Checked again, so a rule written by hand, not with allow() or deny(), throws here as theirs do.
		network: Object.freeze(network.map((rule) => (rule.kind === 'allow' ? allow : deny)(...rule.hosts))),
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
