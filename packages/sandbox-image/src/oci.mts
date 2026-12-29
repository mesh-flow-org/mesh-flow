/** Media types of the OCI image spec, as an archive from `docker save` or `podman save` uses them. */
export const ociMediaTypes = {
	index: 'application/vnd.oci.image.index.v1+json',
	manifest: 'application/vnd.oci.image.manifest.v1+json',
	config: 'application/vnd.oci.image.config.v1+json',
	layer: 'application/vnd.oci.image.layer.v1.tar',
} as const

/** What Docker calls an image index and a manifest, which registries and archives may hold besides OCI's. */
const dockerMediaTypes = {
	index: 'application/vnd.docker.distribution.manifest.list.v2+json',
	manifest: 'application/vnd.docker.distribution.manifest.v2+json',
} as const

/** The media types of a list of manifests, by OCI and by Docker. */
export const indexMediaTypes: readonly string[] = [ociMediaTypes.index, dockerMediaTypes.index]

/** The manifest kinds a registry may answer with, image indexes first, as an `accept` header. */
export const manifestAccept = [...indexMediaTypes, ociMediaTypes.manifest, dockerMediaTypes.manifest].join(', ')

/** The operating system every image here is for, as the OCI image spec names it. */
export const ociOperatingSystem = 'linux'

/** What starts a digest, before its hex: the only algorithm images here are hashed with. */
export const digestPrefix = 'sha256:'

/** A digest as registries and OCI layouts write it. */
export const digestPattern = /^sha256:[0-9a-f]{64}$/

/** This machine's architecture as the OCI image spec names it: `arm64` on ARM, else `amd64`. */
export function ociArchitecture(): 'arm64' | 'amd64' {
	return process.arch === 'arm64' ? 'arm64' : 'amd64'
}
