import { allow, type BuildNetworkRule } from '@mesh-flow/core'

/**
 * Lets a sandbox build's `RUN` steps restore from nuget.org, such as `dotnet tool install
 * --global` of a tool the image needs. A run restores through `nugetOrg` instead.
 *
 * ```ts
 * dockerfile({
 * 	path: './Dockerfile',
 * 	network: [
 * 		allowDebian(),
 * 		allowNuget(),
 * 	],
 * })
 * ```
 */
export function allowNuget(): BuildNetworkRule {
	return allow('api.nuget.org', 'globalcdn.nuget.org')
}
