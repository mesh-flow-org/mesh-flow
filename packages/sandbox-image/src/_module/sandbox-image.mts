/**
 * Sandbox images from a Dockerfile in a mesh-flow app: the Dockerfile subset every sandbox backend
 * builds the same, the files of its build context, and the hash an unchanged image is known by.
 *
 * @module
 */
export { contextFiles, dockerignoreFile, type ContextFile, type ContextReading } from '../build-context.mts'
export type { Dockerfile, DockerfileStep } from '../dockerfile.mts'
export { imageSourceHash } from '../image-source-hash.mts'
export { ociMediaTypes, writeOciArchive, type OciArchiveOptions } from '../oci-archive.mts'
export { readDockerfile, type DockerfileReading } from '../read-dockerfile.mts'
