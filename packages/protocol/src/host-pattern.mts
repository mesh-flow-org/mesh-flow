import { z } from 'zod'

/** A label of a host name: letters, digits and hyphens, not starting or ending with a hyphen. */
const hostLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/** A label that is a number, decimal or hexadecimal, as the last one of an IPv4 address is. */
const numericLabel = /^(?:\d+|0x[0-9a-f]*)$/

/** What a pattern starts with to match every subdomain of the name after it. */
const anySubdomain = '*.'

/** The longest host name DNS takes. */
const maximumHostLength = 253

/** The trailing dot a fully qualified name may end with. */
const rootDot = /\.$/

/**
 * Why `pattern` isn't a host pattern, or `undefined` when it is one: a host name in lower case,
 * such as `deb.debian.org`, or `*.` and one, such as `*.example.org`, which matches every
 * subdomain of `example.org` but not `example.org` itself. Addresses aren't patterns: a build
 * reaches hosts by name.
 */
export function hostPatternProblem(pattern: string): string | undefined {
	const spelled = pattern.toLowerCase().replace(rootDot, '')
	if (spelled === pattern || problemAsSpelled(spelled) !== undefined) return problemAsSpelled(pattern)
	const mistake = pattern === pattern.toLowerCase() ? 'ends in a dot' : 'is in upper case'
	return `${JSON.stringify(pattern)} ${mistake}: write it as ${spelled}.`
}

/** Why `pattern` isn't a host pattern as it's written, without a look at how it could be. */
function problemAsSpelled(pattern: string): string | undefined {
	const name = pattern.startsWith(anySubdomain) ? pattern.slice(anySubdomain.length) : pattern
	if (!isHostName(name)) {
		return `${JSON.stringify(pattern)} isn't a host pattern: write a host name in lower case, such as deb.debian.org, or *. and one, such as *.example.org.`
	}
	if (looksLikeAddress(name)) {
		return `${JSON.stringify(pattern)} is an address: a build reaches hosts by name, so name the host.`
	}
	if (name.split('.').length < 2 && pattern.startsWith(anySubdomain)) {
		return `${JSON.stringify(pattern)} would match a whole top-level domain: name the domain under it, such as *.example.org.`
	}
	return undefined
}

/** A host pattern, as {@link hostPatternProblem} takes it. */
export const HostPattern = z.string().superRefine((pattern, context) => {
	const problem = hostPatternProblem(pattern)
	if (problem !== undefined) context.addIssue({ code: 'custom', message: problem })
})

/**
 * `host` as patterns match it: in lower case and without a trailing dot, or `undefined` when it
 * isn't a host name, such as an address, or a name with a space or a byte DNS doesn't take.
 */
export function matchableHost(host: string): string | undefined {
	const name = host.toLowerCase().replace(rootDot, '')
	return isHostName(name) && !looksLikeAddress(name) ? name : undefined
}

/**
 * Whether the host name `name`, as {@link matchableHost} gives it, matches `pattern`: the name
 * itself, or a subdomain for a `*.` pattern.
 */
export function matchesHostPattern(pattern: string, name: string): boolean {
	if (!pattern.startsWith(anySubdomain)) return name === pattern
	// The pattern without its `*`: a subdomain ends in a dot and the domain.
	return name.endsWith(pattern.slice(anySubdomain.length - 1))
}

/** Whether `name` is a host name in lower case: labels DNS takes, within its length. */
function isHostName(name: string): boolean {
	return name.length > 0 && name.length <= maximumHostLength && name.split('.').every((label) => hostLabel.test(label))
}

/** Whether `name` ends in a number, as an IPv4 address does: no top-level domain is one. */
function looksLikeAddress(name: string): boolean {
	return numericLabel.test(name.split('.').at(-1) ?? '')
}
