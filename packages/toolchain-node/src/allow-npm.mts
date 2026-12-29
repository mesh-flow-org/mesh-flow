import { allow, type BuildNetworkRule } from '@mesh-flow/core'

/**
 * Lets a sandbox build's `RUN` steps install from the public npm registry, such as `npm install
 * --global` of a tool the image needs. A run restores through `npmRegistry` instead.
 *
 * ```ts
 * dockerfile({
 * 	path: './Dockerfile',
 * 	network: [
 * 		allowDebian(),
 * 		allowNpm(),
 * 	],
 * })
 * ```
 */
export function allowNpm(): BuildNetworkRule {
	return allow('registry.npmjs.org')
}
