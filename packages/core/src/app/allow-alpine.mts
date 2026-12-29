import type { BuildNetworkRule } from '@mesh-flow/protocol'
import { allow } from './build-network.mts'

/** Lets a sandbox build's `RUN` steps install Alpine packages with `apk`, from its CDN. */
export function allowAlpine(): BuildNetworkRule {
	return allow('dl-cdn.alpinelinux.org')
}
