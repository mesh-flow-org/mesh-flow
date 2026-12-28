import type { BackendName } from './backend-name.mts'
import type { PausedSandbox } from './paused-sandbox.mts'
import type { Sandbox } from './sandbox.mts'
import type { SandboxSpecification } from './sandbox-specification.mts'

/** What {@link SandboxBackend.buildImage} builds an image from, and where it writes it. */
export interface BackendImageBuild {
	/** The Dockerfile, in the subset `readDockerfile` of `@mesh-flow/sandbox-image` takes. */
	readonly dockerfile: string
	/** The build context: the folder its `COPY` steps take files from. */
	readonly context: string
	/** The OCI archive to write, for {@link SandboxBackend.importImage}. */
	readonly archive: string
	/** What the build sandbox gets. */
	readonly cpus: number
	readonly memoryMb: number
	/** Hears what the build does, a line at a time. */
	readonly log: (line: string) => void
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
	 * Makes the image in an OCI archive, a tar of an OCI image layout as `podman save --format
	 * oci-archive` or `docker save` write it, known here as `reference`, which
	 * `builtImageReference` names. A sandbox can then be created from it with no registry. A built
	 * image's reference says what it holds, so importing one that is already here does nothing.
	 */
	importImage(archive: string, reference: string, abortSignal: AbortSignal): Promise<void>
	/** Whether an image built and imported here as `reference` is still here. */
	hasImage(reference: string, abortSignal: AbortSignal): Promise<boolean>
	/**
	 * Builds the image a Dockerfile describes without Docker or Podman, for a machine that has
	 * neither: its steps run in a sandbox of the base image on this backend, which reaches the
	 * network so a `RUN` can install software.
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
