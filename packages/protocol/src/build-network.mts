import { z } from 'zod'

/** A label of a host name: letters, digits and hyphens, not starting or ending with a hyphen. */
const hostLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/** What a pattern starts with to match every subdomain of the name after it. */
const anySubdomain = '*.'

/** The longest host name DNS takes. */
const maximumHostLength = 253

/**
 * Why `pattern` isn't a host pattern, or `undefined` when it is one: a host name in lower case,
 * such as `deb.debian.org`, or `*.` and one, such as `*.example.org`, which matches every
 * subdomain of `example.org` but not `example.org` itself. Addresses aren't patterns: a build
 * reaches hosts by name.
 */
export function hostPatternProblem(pattern: string): string | undefined {
	const name = pattern.startsWith(anySubdomain) ? pattern.slice(anySubdomain.length) : pattern
	const labels = name.split('.')
	if (name.length === 0 || name.length > maximumHostLength || labels.some((label) => !hostLabel.test(label))) {
		return `${JSON.stringify(pattern)} isn't a host pattern: write a host name in lower case, such as deb.debian.org, or *. and one, such as *.example.org.`
	}
	if (/^\d+$/.test(labels.at(-1) ?? '')) {
		return `${JSON.stringify(pattern)} is an address: a build reaches hosts by name, so name the host.`
	}
	if (labels.length < 2 && pattern.startsWith(anySubdomain)) {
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
 * One rule of a sandbox build's network: the hosts a `RUN` may reach, or may not. A deny wins over
 * an allow, whichever comes first.
 */
export const BuildNetworkRule = z.object({
	kind: z.enum(['allow', 'deny']),
	hosts: z.array(HostPattern).min(1).readonly(),
})
export type BuildNetworkRule = z.infer<typeof BuildNetworkRule>

/** Whether `host` matches `pattern`: the host itself, or a subdomain for a `*.` pattern. */
export function matchesHostPattern(pattern: string, host: string): boolean {
	const name = host.toLowerCase().replace(/\.$/, '')
	if (!pattern.startsWith(anySubdomain)) return name === pattern
	return name.endsWith(pattern.slice(1))
}

/** Whether a build with the network `rules` may reach `host`: an allow matches it, and no deny does. */
export function buildNetworkAllows(rules: readonly BuildNetworkRule[], host: string): boolean {
	const matching = (kind: BuildNetworkRule['kind']) =>
		rules.some((rule) => rule.kind === kind && rule.hosts.some((pattern) => matchesHostPattern(pattern, host)))
	return matching('allow') && !matching('deny')
}
