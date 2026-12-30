import type { BuildProxyEndpoints, ProgressListener } from '@mesh-flow/sandbox-image'
import type { BackendName } from './backend-name.mts'
import type { PausedSandbox } from './paused-sandbox.mts'
import type { Sandbox } from './sandbox.mts'
import type { SandboxSpecification } from './sandbox-specification.mts'

/** What {@link SandboxBackend.buildImage} builds an image from, where it writes it, and what the build sandbox gets. */
export interface BackendImageBuild {
	/** The Dockerfile, in the subset `readDockerfile` takes. */
	readonly dockerfile: string
	/**
	 * The build context: the folder its `COPY` steps take files from. A pattern is matched without
	 * what `.dockerignore` leaves out, but what a `COPY` takes is copied as the folder has it, so give
	 * only what `contextFiles` (`@mesh-flow/sandbox-image`) takes, as the engine does.
	 */
	readonly context: string
	/** The OCI archive to write, which a sandbox backend imports. */
	readonly archive: string
	/**
	 * The digest the base image's tag points at, looked up for this build, which this build pulls
	 * rather than one it has from before. Without it, the tag as it stands.
	 */
	readonly baseDigest?: string
	/** How many CPUs the build sandbox has. */
	readonly cpus: number
	/** How much memory the build sandbox has, in MB. */
	readonly memoryMb: number
	/**
	 * The build proxy, the build sandbox's only way out: a `RUN` reaches what the proxy lets through. On
	 * gVisor `HTTP_PROXY` and `HTTPS_PROXY` point at it; on microsandbox every connection of the VM goes to it.
	 */
	readonly proxy: BuildProxyEndpoints
	/** Hears what the build does, a line at a time, such as the engine's log. */
	readonly log: (line: string) => void
	/** Hears how far packing the built image has come. Default: nothing hears it. */
	readonly progress?: ProgressListener
	/** Stops the build, and removes its sandbox, promptly. */
	readonly abortSignal: AbortSignal
}

/** A sandbox a backend still holds, found by {@link SandboxBackend.list}. */
export interface HeldSandbox {
	readonly id: string
	readonly state: 'running' | 'paused'
}

/**
 * Creates, resumes and cleans up sandboxes on one kind of backend.
 *
 * `close` leaves nothing running: it aborts calls still in flight and destroys every sandbox this
 * backend created or resumed that isn't paused yet. Pause the ones worth keeping first.
 */
export interface SandboxBackend {
	readonly name: BackendName
	/** Starts a new sandbox. Every call makes a new one, with a new id. */
	create(specification: SandboxSpecification, abortSignal: AbortSignal): Promise<Sandbox>
	/**
	 * Starts a paused sandbox again, with the same id. Throws a `BackendMismatchError` when another
	 * backend made the pause, and refuses a sandbox that is already running here.
	 */
	resume(paused: PausedSandbox, abortSignal: AbortSignal): Promise<Sandbox>
	/** Every mesh-flow sandbox this backend holds, running or paused, also from earlier processes. */
	list(abortSignal: AbortSignal): Promise<HeldSandbox[]>
	/** Removes a sandbox by id, running or paused. Removing one that is already gone is fine. */
	remove(id: string, abortSignal: AbortSignal): Promise<void>
	/**
	 * Makes the image in an OCI archive, a tar of an OCI image layout as the engine's builds write it
	 * with `writeOciArchive` (`@mesh-flow/sandbox-image`), known here as `reference`, which
	 * `builtImageReference` names. A sandbox can then be created from it with no registry. A built
	 * image's reference is its build's own, so importing one that is already here does nothing.
	 */
	importImage(archive: string, reference: string, abortSignal: AbortSignal): Promise<void>
	/** Whether an image built and imported here as `reference` is still here. */
	hasImage(reference: string, abortSignal: AbortSignal): Promise<boolean>
	/**
	 * Builds the image a Dockerfile describes, the same on every machine: its steps run in a sandbox
	 * of the base image on this backend, which reaches the network only through the build proxy.
	 */
	buildImage(build: BackendImageBuild): Promise<void>
	/** The images built by the engine and imported here, by the reference each was imported as. */
	builtImages(abortSignal: AbortSignal): Promise<readonly string[]>
	/**
	 * Removes an imported image. Sandboxes and pauses made from it may stop working, so only remove
	 * one nothing uses any more. Removing one that is already gone is fine.
	 */
	removeImage(reference: string, abortSignal: AbortSignal): Promise<void>
	/** Destroys every running sandbox and waits for cleanup in flight, as long as `abortSignal` allows. */
	close(abortSignal: AbortSignal): Promise<void>
}
