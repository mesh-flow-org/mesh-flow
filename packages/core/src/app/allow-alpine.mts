import type { BuildNetworkRule } from '@mesh-flow/protocol'
import { allow } from './build-network.mts'

/** Lets a build install Alpine packages with `apk`. */
export function allowAlpine(): BuildNetworkRule {
	return allow('dl-cdn.alpinelinux.org')
}
