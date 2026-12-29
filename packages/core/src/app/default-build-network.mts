import type { BuildNetworkRule } from '@mesh-flow/protocol'
import { allowAlpine } from './allow-alpine.mts'
import { allowDebian } from './allow-debian.mts'
import { allowUbuntu } from './allow-ubuntu.mts'

/**
 * The network of a build whose `dockerfile` names none: the package sources of the usual base
 * images' systems, Debian, Ubuntu and Alpine, so their package manager installs software, and
 * nothing else.
 */
export function defaultBuildNetwork(): readonly BuildNetworkRule[] {
	return [allowDebian(), allowUbuntu(), allowAlpine()]
}
