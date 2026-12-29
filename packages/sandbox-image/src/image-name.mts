/** An image reference taken apart: the registry it's on, its repository there, and its tag or digest. */
export interface ImageName {
	/** The registry's host, such as `registry-1.docker.io` for Docker Hub or `ghcr.io`. */
	readonly registry: string
	/** The repository on the registry, such as `library/node`. */
	readonly repository: string
	/** The tag, such as `26-slim`, or a digest such as `sha256:…`. */
	readonly reference: string
}

/** Where Docker Hub serves images, which `docker.io` and a name without a registry stand for. */
export const dockerHub = 'registry-1.docker.io'

/** The tag Docker takes for a reference without one. */
const defaultTag = 'latest'

/**
 * Takes an image reference apart as `docker pull` reads it: `node:26-slim` is `library/node` on
 * Docker Hub, `ghcr.io/team/tools:1` is on `ghcr.io`, and a reference without a tag is `latest`.
 */
export function parseImageName(image: string): ImageName {
	const [nameAndTag = image, digest] = image.split('@')
	const colon = nameAndTag.lastIndexOf(':')
	const hasTag = colon > nameAndTag.lastIndexOf('/')
	const name = hasTag ? nameAndTag.slice(0, colon) : nameAndTag
	const tag = hasTag ? nameAndTag.slice(colon + 1) : defaultTag
	const [first = '', ...rest] = name.split('/')
	const onRegistry = rest.length > 0 && (first.includes('.') || first.includes(':') || first === 'localhost')
	const registry = onRegistry && first !== 'docker.io' ? first : dockerHub
	const path = onRegistry ? rest.join('/') : name
	const repository = registry === dockerHub && !path.includes('/') ? `library/${path}` : path
	return { registry, repository, reference: digest ?? tag }
}

/**
 * `image` pinned to `digest`, such as `node:26-slim@sha256:…`, so a pull takes exactly that image
 * whatever its tag points at by then. An image that names a digest already keeps its own.
 */
export function pinnedImage(image: string, digest: string): string {
	return image.includes('@') ? image : `${image}@${digest}`
}
