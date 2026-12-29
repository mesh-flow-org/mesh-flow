import type { BuildNetworkRule } from '@mesh-flow/protocol'
import { allow } from './build-network.mts'

/** Lets a build install Debian packages with `apt-get`, as on `node:26-slim`. */
export function allowDebian(): BuildNetworkRule {
	return allow('deb.debian.org', 'security.debian.org')
}
