/**
 * Sandbox images from a Dockerfile in a mesh-flow app: the Dockerfile subset every sandbox backend
 * builds the same, the files of its build context and the hash of that source, the digest its base
 * image's tag points at, the build proxy a backend's build reaches the network through, and the
 * OCI archive a backend imports, with the pieces of the OCI image spec that backends read it with,
 * and how far packing it has come.
 *
 * @module
 */
export { baseImageDigest, type BaseImageDigest } from '../base-image-digest.mts'
export { contextFiles, copyPatternMatches, type ContextFile, type ContextReading } from '../build-context.mts'
export {
	anyHost,
	internetOnly,
	type BuildDestination,
	type CheckDestination,
	type CheckHost,
	type DestinationDecision,
} from '../build-destination.mts'
export { startBuildProxy, type BuildProxy, type BuildProxyEndpoints, type BuildProxyOptions } from '../build-proxy.mts'
export { contextFileMode, contextFolderMode } from '../context-mode.mts'
export { copySourcePath, isCopyPattern, leavesBuildContext } from '../copy-source.mts'
export { countedBytes, type CountedBytes } from '../counted-bytes.mts'
export type { Dockerfile, DockerfileStep } from '../dockerfile.mts'
export { expandDockerfileValue } from '../dockerfile-value.mts'
export { followFileGrowth, type FileGrowth } from '../follow-file-growth.mts'
export { followTask, type FollowedTask } from '../follow-task.mts'
export { forwarderAddress, forwarderBinary, proxyEnvironment, type ForwarderArchitecture } from '../forwarder.mts'
export { dockerHub, parseImageName, pinnedImage, type ImageName } from '../image-name.mts'
export { imageSourceHash } from '../image-source-hash.mts'
export { imageStartOf, type ImageStart } from '../image-start.mts'
export { digestPattern, digestPrefix, indexMediaTypes, manifestAccept, ociArchitecture, ociOperatingSystem } from '../oci.mts'
export { writeOciArchive, type OciArchiveOptions } from '../oci-archive.mts'
export { fileDigest, ociBlobPath } from '../oci-blob.mts'
export { noProgress, type Progress, type ProgressListener, type ProgressState } from '../progress.mts'
export { readDockerfile, type DockerfileReading } from '../read-dockerfile.mts'
