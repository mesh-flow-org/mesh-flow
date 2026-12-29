import type { BuildNetworkRule } from '@mesh-flow/protocol'
import { allow } from './build-network.mts'

/**
 * The rule that lets a sandbox build's `RUN` steps install Debian packages with `apt-get`, as on `node:26-slim`,
 * from `deb.debian.org` and the security updates on `security.debian.org`.
 */
export const allowDebian: BuildNetworkRule = allow('deb.debian.org', 'security.debian.org')
