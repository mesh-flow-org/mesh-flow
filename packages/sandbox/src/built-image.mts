/** What every image the engine built for a sandbox is named, before its tag. */
const builtImageRepository = 'localhost/mesh-flow-sandbox'

/** A built image's tag: hex, of at least 16 digits so no two builds share one, at most 64. */
const builtImageTag = /^[0-9a-f]{16,64}$/

/**
 * The reference a sandbox image built by the engine is imported under, from a tag in hex that the
 * build has to itself, such as `localhost/mesh-flow-sandbox:3f2a…`: one by that name is always that
 * build. Backends never pull such an image: it's there because it was imported, or it isn't there.
 */
export function builtImageReference(tag: string): string {
	if (!builtImageTag.test(tag)) throw new Error(`A built image's tag is hex, of 16 to 64 digits, not ${tag}.`)
	return `${builtImageRepository}:${tag}`
}

/** Whether `reference` names an image the engine built, rather than one on a registry. */
export function isBuiltImage(reference: string): boolean {
	const prefix = `${builtImageRepository}:`
	return reference.startsWith(prefix) && builtImageTag.test(reference.slice(prefix.length))
}

/**
 * Throws unless `reference` names an image the engine built. An archive imported under another name,
 * such as `node:26-slim`, would be used in place of the image that name pulls.
 */
export function assertBuiltImage(reference: string): void {
	if (!isBuiltImage(reference)) throw new Error(`Only an image the engine built is imported, not ${reference}.`)
}

/** Whether a tool's name for an image is `reference`, which it may write with a registry in front, as `docker.io/…`. */
export function namesReference(name: string, reference: string): boolean {
	return name === reference || name.endsWith(`/${reference}`)
}

/**
 * The built image a tool's name for an image stands for, when it names one: some tools write a
 * registry in front of the reference, such as `docker.io/localhost/mesh-flow-sandbox:3f2a…`.
 */
export function builtImageIn(name: string): string | undefined {
	const start = name.lastIndexOf(`${builtImageRepository}:`)
	if (start === -1) return undefined
	const reference = name.slice(start)
	return isBuiltImage(reference) && namesReference(name, reference) ? reference : undefined
}
