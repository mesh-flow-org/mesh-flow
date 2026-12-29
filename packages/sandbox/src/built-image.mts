/** What every image the engine built for a sandbox is named, before its tag. */
const builtImageRepository = 'localhost/mesh-flow-sandbox'

/** A built image's tag: a hash in hex, of at least 16 digits so no two sources share one, at most a whole SHA-256. */
const builtImageTag = /^[0-9a-f]{16,64}$/

/**
 * The reference a sandbox image built by the engine is imported under, from the hash of what it was
 * built from, such as `localhost/mesh-flow-sandbox:3f2a…`. Backends never pull such an image: it's
 * there because it was imported, or it isn't there at all.
 */
export function builtImageReference(hash: string): string {
	if (!builtImageTag.test(hash)) throw new Error(`A built image is named by a hash in hex, not ${hash}.`)
	return `${builtImageRepository}:${hash}`
}

/** Whether `reference` names an image the engine built, rather than one on a registry. */
export function isBuiltImage(reference: string): boolean {
	const prefix = `${builtImageRepository}:`
	return reference.startsWith(prefix) && builtImageTag.test(reference.slice(prefix.length))
}

/**
 * The built image a name stands for, when it names one: some tools write a registry in front of
 * the reference, such as `docker.io/localhost/mesh-flow-sandbox:3f2a…`.
 */
export function builtImageIn(name: string): string | undefined {
	const start = name.indexOf(builtImageRepository)
	if (start === -1) return undefined
	const reference = name.slice(start)
	return isBuiltImage(reference) ? reference : undefined
}
