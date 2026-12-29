import { allow, type BuildNetworkRule } from '@mesh-flow/core'

/**
 * Lets a sandbox build's `RUN` steps install a .NET SDK with Microsoft's `dotnet-install.sh`,
 * which `https://dot.net/v1/dotnet-install.sh` fetches, and the SDK it downloads, which it looks up
 * through `aka.ms` links first when given a channel without a version.
 *
 * ```ts
 * dockerfile({
 * 	path: './Dockerfile',
 * 	network: [
 * 		allowDebian(),
 * 		allowDotnetInstall(),
 * 	],
 * })
 * ```
 */
export function allowDotnetInstall(): BuildNetworkRule {
	return allow('dot.net', 'aka.ms', 'dotnet.microsoft.com', 'builds.dotnet.microsoft.com', 'ci.dot.net')
}
