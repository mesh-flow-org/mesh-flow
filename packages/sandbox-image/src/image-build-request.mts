/** What any build of a Dockerfile takes: the source, where the image goes, and who hears about it. */
export interface ImageBuildRequest {
	/** The Dockerfile, in the subset `readDockerfile` takes. */
	readonly dockerfile: string
	/** The build context: the folder its `COPY` steps take files from. */
	readonly context: string
	/** The OCI archive to write, which a sandbox backend imports. */
	readonly archive: string
	/**
	 * The digest the base image's tag points at, looked up for this build. A backend's own build
	 * pulls that image rather than one it has from before; Docker and Podman pull the tag anew.
	 * Without it, the tag as it stands.
	 */
	readonly baseDigest?: string
	/** Hears what the build does, a line at a time, such as the engine's log. */
	readonly log: (line: string) => void
	readonly abortSignal: AbortSignal
}
