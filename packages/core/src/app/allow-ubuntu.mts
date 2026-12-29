import type { BuildNetworkRule } from '@mesh-flow/protocol'
import { allow } from './build-network.mts'

/** Lets a build install Ubuntu packages with `apt-get`, on amd64 and on arm64. */
export function allowUbuntu(): BuildNetworkRule {
	return allow('archive.ubuntu.com', 'security.ubuntu.com', 'ports.ubuntu.com')
}
