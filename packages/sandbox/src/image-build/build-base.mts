import { pinnedImage } from '@mesh-flow/sandbox-image'

/** The image a build pulls, and whether the build pinned it, which makes that pull the build's own. */
export interface BuildBase {
	readonly image: string
	readonly pinnedByBuild: boolean
}

/**
 * The image a build of a Dockerfile `FROM` `base` pulls: pinned to `baseDigest` when the engine
 * looked one up, so it builds on what the lookup saw. A pull the build pinned is named by nothing
 * else, so the build removes it once it's done: each new digest would leave a whole image behind.
 */
export function buildBase(base: string, baseDigest: string | undefined): BuildBase {
	if (baseDigest === undefined || base.includes('@')) return { image: base, pinnedByBuild: false }
	return { image: pinnedImage(base, baseDigest), pinnedByBuild: true }
}
