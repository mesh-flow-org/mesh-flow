/**
 * Sandbox images from a Dockerfile in a mesh-flow app: the Dockerfile subset every sandbox backend
 * builds the same, the files of its build context and the hash of that source, the digest its base
 * image's tag points at, a build with Docker or Podman, and the OCI archive a backend imports, with
 * the pieces of the OCI image spec that backends read it with.
 *
 * @module
 */
export { baseImageDigest, type BaseImageDigest } from '../base-image-digest.mts'
export { contextFiles, type ContextFile, type ContextReading } from '../build-context.mts'
export {
	internetOnly,
	isLocalAddress,
	type BuildDestination,
	type CheckDestination,
	type DestinationDecision,
} from '../build-destination.mts'
export { startBuildProxy, type BuildProxy, type BuildProxyEndpoints, type BuildProxyOptions } from '../build-proxy.mts'
export { buildImageWith, findImageBuilder, type BuildImageOptions, type ImageBuilderTool } from '../cli-image-builder.mts'
export { copySourcePath, isCopyPattern, leavesBuildContext } from '../copy-source.mts'
export type { Dockerfile, DockerfileStep } from '../dockerfile.mts'
export {
	forwarderAddress,
	forwarderArchitectures,
	forwarderBinary,
	forwarderMount,
	proxyEnvironment,
	proxySocketMount,
	type ForwarderArchitecture,
} from '../forwarder.mts'
export type { ImageBuildRequest } from '../image-build-request.mts'
export { dockerHub, parseImageName, pinnedImage, type ImageName } from '../image-name.mts'
export { imageSourceHash } from '../image-source-hash.mts'
export { imageStartOf, type ImageConfigFields, type ImageStart } from '../image-start.mts'
export { messageOf } from '../message-of.mts'
export { digestPattern, digestPrefix, indexMediaTypes, manifestAccept, ociArchitecture, ociOperatingSystem } from '../oci.mts'
export { writeOciArchive, type OciArchiveOptions } from '../oci-archive.mts'
export { readDockerfile, type DockerfileReading } from '../read-dockerfile.mts'
export { failedOutputLines } from '../run-tool.mts'
