import { allow, type BuildNetworkRule } from '@mesh-flow/core'

/**
 * The rule that lets a sandbox build's `RUN` steps install from the public npm registry, such as `npm install
 * --global` of a tool the image needs. A run restores through `npmRegistry` instead.
 *
 * ```ts
 * dockerfile({
 * 	path: './Dockerfile',
 * 	build: {
 * 		network: [
 * 			allowDebian,
 * 			allowNpm,
 * 		],
 * 	},
 * })
 * ```
 */
export const allowNpm: BuildNetworkRule = allow('registry.npmjs.org')
