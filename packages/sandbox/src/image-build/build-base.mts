import { pinnedImage } from '@mesh-flow/sandbox-image'

/** The image a build pulls, and whether the build pinned it. */
export interface BuildBase {
	/** The image the build pulls. */
	readonly image: string
	/** Whether the build pinned it, so a pull of it is the build's own to remove. */
	readonly pinnedByBuild: boolean
}

/**
 * The image a build of a Dockerfile `FROM` `base` pulls: pinned to `baseDigest` when the engine
 * looked one up, so it builds on what the lookup saw. A `FROM` that names a digest itself is
 * pulled as written, and kept. A pull the build pinned, of an image that wasn't there before, is
 * the build's own, so the build removes it once it's done: each new digest would leave a whole
 * image behind. One that was there before may be another's, such as an app that names that very
 * reference, and is kept. So is one a build that was stopped halfway, such as by a crash, left:
 * it's removed only by hand.
 */
export function buildBase(base: string, baseDigest: string | undefined): BuildBase {
	if (baseDigest === undefined || base.includes('@')) return { image: base, pinnedByBuild: false }
	return { image: pinnedImage(base, baseDigest), pinnedByBuild: true }
}
