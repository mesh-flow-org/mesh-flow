import { z } from 'zod'
import { HostPattern, matchableHost, matchesHostPattern } from './host-pattern.mts'

/**
 * One rule of a sandbox build's network: the hosts a `RUN` may reach, or may not. A deny wins over
 * an allow, whichever comes first.
 */
export const BuildNetworkRule = z.object({
	kind: z.enum(['allow', 'deny']),
	hosts: z.array(HostPattern).min(1).readonly(),
})
export type BuildNetworkRule = z.infer<typeof BuildNetworkRule>

/**
 * Whether a build with some network rules may reach a host, and why not: a deny matches it, no
 * allow does, or it isn't a host name the rules could match, such as an address.
 */
export type BuildNetworkDecision = { readonly allowed: true } | { readonly allowed: false; readonly because: BuildNetworkRefusal }

/** Why a build network refuses a host: a deny matches it, no allow does, or it isn't a host name. */
export type BuildNetworkRefusal = 'denied' | 'not-allowed' | 'no-host-name'

/** Whether a build with the network `rules` may reach `host`: an allow matches it, and no deny does. */
export function buildNetworkDecision(rules: readonly BuildNetworkRule[], host: string): BuildNetworkDecision {
	const name = matchableHost(host)
	if (name === undefined) return { allowed: false, because: 'no-host-name' }
	const matching = (kind: BuildNetworkRule['kind']) =>
		rules.some((rule) => rule.kind === kind && rule.hosts.some((pattern) => matchesHostPattern(pattern, name)))
	if (matching('deny')) return { allowed: false, because: 'denied' }
	return matching('allow') ? { allowed: true } : { allowed: false, because: 'not-allowed' }
}
