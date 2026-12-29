import { hostPatternProblem, type BuildNetworkRule } from '@mesh-flow/protocol'

/** Makes a frozen `kind` rule of `patterns`, and throws when there are none or one isn't a host pattern. */
function rule(kind: BuildNetworkRule['kind'], patterns: readonly string[]): BuildNetworkRule {
	if (patterns.length === 0) throw new Error(`${kind} names no host: give it one or more, such as ${kind}('example.org').`)
	for (const pattern of patterns) {
		const problem = hostPatternProblem(pattern)
		if (problem !== undefined) throw new Error(`${kind}: ${problem}`)
	}
	return Object.freeze({ kind, hosts: Object.freeze([...patterns]) })
}

/**
 * Lets a sandbox build's `RUN` steps reach these hosts, on any port: host names, such as
 * `deb.debian.org`, or `*.` and one, such as `*.example.org` for every subdomain of `example.org`.
 * A pattern that isn't one throws. Use `*.` only for a domain of your own: anyone can have a
 * subdomain of one such as `github.io`.
 *
 * ```ts
 * dockerfile({
 * 	path: './Dockerfile',
 * 	build: {
 * 		network: [
 * 			allowDebian,
 * 			allow('*.example.org'),
 * 		],
 * 	},
 * })
 * ```
 */
export function allow(...patterns: readonly string[]): BuildNetworkRule {
	return rule('allow', patterns)
}

/**
 * Keeps a sandbox build's `RUN` steps from these hosts, even where an `allow` matches them too:
 * a deny always wins, whatever the order. Takes the same patterns as {@link allow}.
 */
export function deny(...patterns: readonly string[]): BuildNetworkRule {
	return rule('deny', patterns)
}
