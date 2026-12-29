import { allow, type BuildNetworkRule } from '@mesh-flow/core'

/**
 * The rule that lets a sandbox build's `RUN` steps restore from nuget.org, such as `dotnet tool install
 * --global` of a tool the image needs: `api.nuget.org` serves the feed and its packages, and
 * `globalcdn.nuget.org` is the CDN nuget.org has its downloads on. A run restores through `nugetOrg`
 * instead. A `RUN` that restores may wait on the certificate revocation hosts, which aren't allowed,
 * unless `ENV NUGET_CERT_REVOCATION_MODE=offline` comes before it.
 *
 * ```ts
 * dockerfile({
 * 	path: './Dockerfile',
 * 	build: {
 * 		network: [
 * 			allowDebian,
 * 			allowNuget,
 * 		],
 * 	},
 * })
 * ```
 */
export const allowNuget: BuildNetworkRule = allow('api.nuget.org', 'globalcdn.nuget.org')
