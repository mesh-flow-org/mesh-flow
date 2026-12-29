import { hostPatternProblem, type BuildNetworkRule } from '@mesh-flow/protocol'

/** Checks every pattern, and throws for the first that isn't a host pattern. */
function rule(kind: BuildNetworkRule['kind'], patterns: readonly string[]): BuildNetworkRule {
	if (patterns.length === 0) throw new Error(`${kind} names no host: give it one or more, such as ${kind}('deb.debian.org').`)
	for (const pattern of patterns) {
		const problem = hostPatternProblem(pattern)
		if (problem !== undefined) throw new Error(`${kind}: ${problem}`)
	}
	return Object.freeze({ kind, hosts: Object.freeze([...patterns]) })
}

/**
 * Lets a sandbox build's `RUN` steps reach these hosts: host names, such as `deb.debian.org`, or
 * `*.` and one, such as `*.example.org` for every subdomain of `example.org`. A pattern that isn't
 * one throws.
 *
 * ```ts
 * dockerfile({
 * 	path: 'Dockerfile',
 * 	network: [
 * 		allowDebian(),
 * 		allow('*.example.org'),
 * 	],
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

/** Lets a build install Debian packages with `apt-get`, as on `node:26-slim`. */
export function allowDebian(): BuildNetworkRule {
	return allow('deb.debian.org', 'security.debian.org')
}

/** Lets a build install Ubuntu packages with `apt-get`, on amd64 and on arm64. */
export function allowUbuntu(): BuildNetworkRule {
	return allow('archive.ubuntu.com', 'security.ubuntu.com', 'ports.ubuntu.com')
}

/** Lets a build install Alpine packages with `apk`. */
export function allowAlpine(): BuildNetworkRule {
	return allow('dl-cdn.alpinelinux.org')
}

/**
 * The network of a build whose `dockerfile` names none: the package sources of the usual base
 * images' systems, Debian, Ubuntu and Alpine, so their package manager installs software, and
 * nothing else.
 */
export function defaultBuildNetwork(): readonly BuildNetworkRule[] {
	return [allowDebian(), allowUbuntu(), allowAlpine()]
}
