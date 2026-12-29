import type { BuildNetworkRule } from '@mesh-flow/protocol'
import { allow } from './build-network.mts'

/**
 * The rule that lets a sandbox build's `RUN` steps install Ubuntu packages with `apt-get`: from `archive.ubuntu.com`
 * and `security.ubuntu.com` on amd64, and from `ports.ubuntu.com` on arm64.
 */
export const allowUbuntu: BuildNetworkRule = allow('archive.ubuntu.com', 'security.ubuntu.com', 'ports.ubuntu.com')
