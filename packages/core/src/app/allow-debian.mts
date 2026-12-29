import type { BuildNetworkRule } from '@mesh-flow/protocol'
import { allow } from './build-network.mts'

/**
 * Lets a sandbox build's `RUN` steps install Debian packages with `apt-get`, as on `node:26-slim`,
 * from `deb.debian.org` and the security updates on `security.debian.org`.
 */
export function allowDebian(): BuildNetworkRule {
	return allow('deb.debian.org', 'security.debian.org')
}
