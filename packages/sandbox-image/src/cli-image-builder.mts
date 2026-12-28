import { randomBytes } from 'node:crypto'
import { duration } from '@mesh-flow/duration'
import { runTool, toolAnswers } from './run-tool.mts'

/** How long removing the tool's copy of a built image may take, also after the build was cut short. */
const removeTimeout = duration.of('30s')

/** A container tool on this machine that builds images: Docker, or Podman without a daemon. */
export type ImageBuilderTool = 'docker' | 'podman'

/** What {@link buildImageWith} builds, and where the image goes. */
export interface BuildImageOptions {
	readonly tool: ImageBuilderTool
	/** The Dockerfile. */
	readonly dockerfile: string
	/** The build context, a folder. */
	readonly context: string
	/** The OCI archive to write. */
	readonly out: string
	/** Where each line the tool prints goes, such as the engine's log. */
	readonly log: (line: string) => void
	readonly abortSignal: AbortSignal
}

/**
 * The tool that builds images here: Docker when its daemon answers, else Podman, else none. Docker
 * has to be 25 or newer, whose `docker save` writes an OCI image layout.
 */
export async function findImageBuilder(abortSignal: AbortSignal): Promise<ImageBuilderTool | undefined> {
	if (await toolAnswers(['docker', 'version', '--format', '{{.Server.Version}}'], abortSignal)) return 'docker'
	if (await toolAnswers(['podman', 'version'], abortSignal)) return 'podman'
	return undefined
}

/**
 * Builds the image with Docker or Podman and saves it as an OCI archive, which every sandbox backend
 * imports. The base image is always pulled again, so the build starts from what its tag points at
 * now. The tool's own copy of the image is removed afterwards: the archive is what's kept.
 */
export async function buildImageWith(options: BuildImageOptions): Promise<void> {
	const { tool, log, abortSignal } = options
	const tag = `localhost/mesh-flow-build:${randomBytes(8).toString('hex')}`
	const pull = tool === 'docker' ? '--pull' : '--pull=always'
	try {
		await runTool([tool, 'build', pull, '--file', options.dockerfile, '--tag', tag, options.context], log, abortSignal)
		const format = tool === 'docker' ? [] : ['--format', 'oci-archive']
		await runTool([tool, 'save', ...format, '--output', options.out, tag], log, abortSignal)
	} finally {
		// Not with the caller's signal: a build cut short leaves its tag behind otherwise.
		await runTool([tool, 'image', 'rm', '--force', tag], () => undefined, removeTimeout.toAbortSignal()).catch(() => undefined)
	}
}
