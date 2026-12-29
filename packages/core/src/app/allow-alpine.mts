import type { BuildNetworkRule } from '@mesh-flow/protocol'
import { allow } from './build-network.mts'

/** The rule that lets a sandbox build's `RUN` steps install Alpine packages with `apk`, from its CDN. */
export const allowAlpine: BuildNetworkRule = allow('dl-cdn.alpinelinux.org')
