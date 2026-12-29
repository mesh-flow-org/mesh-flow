import { randomBytes } from 'node:crypto'
import { duration } from '@mesh-flow/duration'
import type { ImageBuildRequest } from './image-build-request.mts'
import { runTool, toolAnswer } from './run-tool.mts'

/** How long removing the tool's copy of a built image may take, also after the build was cut short. */
const removeTimeout = duration.of('30s')

/** The oldest Docker whose `docker save` writes an OCI image layout. */
const minimumDockerMajor = 25

/** What `docker version` calls a daemon that runs Linux containers. */
const linuxDaemon = 'linux'

/** What a built image is tagged as in the tool's own store, before a random part, until it's saved. */
const buildTagPrefix = 'localhost/mesh-flow-build'

/** How many random bytes make a build's tag its own. */
const buildTagBytes = 8

/** A container tool on this machine that builds images: Docker, or Podman without a daemon. */
export type ImageBuilderTool = 'docker' | 'podman'

/** What {@link buildImageWith} builds, and where the image goes. */
export interface BuildImageOptions extends ImageBuildRequest {
	readonly tool: ImageBuilderTool
}

/**
 * The tool that builds images here: Docker when its daemon answers, else Podman, else none. Docker
 * has to be 25 or newer, whose `docker save` writes an OCI image layout, and run Linux containers:
 * a daemon of Windows containers builds no Linux image.
 */
export async function findImageBuilder(abortSignal: AbortSignal): Promise<ImageBuilderTool | undefined> {
	const docker = await toolAnswer(['docker', 'version', '--format', '{{.Server.Os}} {{.Server.Version}}'], abortSignal)
	const [operatingSystem, version] = docker?.trim().split(' ') ?? []
	if (operatingSystem === linuxDaemon && version !== undefined && dockerSavesOci(version)) return 'docker'
	if ((await toolAnswer(['podman', 'version'], abortSignal)) !== undefined) return 'podman'
	return undefined
}

/** Whether a Docker daemon of `version`, as `docker version` prints it, saves images as OCI image layouts. */
export function dockerSavesOci(version: string): boolean {
	return Number(/^(\d+)\./.exec(version.trim())?.[1] ?? 0) >= minimumDockerMajor
}

/**
 * Builds the image with Docker or Podman and saves it as an OCI archive, which every sandbox backend
 * imports. The base image is always pulled again, so the build starts from what its tag points at
 * now. The tool's own copy of the image is removed afterwards: the archive is what's kept.
 */
export async function buildImageWith(options: BuildImageOptions): Promise<void> {
	const { tool, log, abortSignal } = options
	const tag = `${buildTagPrefix}:${randomBytes(buildTagBytes).toString('hex')}`
	// Docker loads the image into its store also with a builder of another kind selected, which keeps it to itself.
	const buildFlags = tool === 'docker' ? ['--pull', '--load'] : ['--pull=always']
	try {
		await runTool([tool, 'build', ...buildFlags, '--file', options.dockerfile, '--tag', tag, options.context], log, abortSignal)
		const format = tool === 'docker' ? [] : ['--format', 'oci-archive']
		await runTool([tool, 'save', ...format, '--output', options.archive, tag], log, abortSignal)
	} finally {
		// Not with the caller's signal: a build cut short leaves its tag behind otherwise.
		await runTool([tool, 'image', 'rm', '--force', tag], () => undefined, removeTimeout.toAbortSignal()).catch(() => undefined)
	}
}
