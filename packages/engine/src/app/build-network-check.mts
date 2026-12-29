import { buildNetworkDecision, matchableHost, type BuildNetworkRefusal, type BuildNetworkRule } from '@mesh-flow/protocol'
import type { CheckHost } from '@mesh-flow/sandbox-image'

/** Why the network refuses `host`, by why its rules didn't allow it. */
const refusalReasons: Record<BuildNetworkRefusal, (host: string) => string> = {
	denied: (host) => `${host} is denied by the network of the sandbox's dockerfile, and a deny wins over an allow.`,
	'not-allowed': (host) => `${host} isn't allowed by the network of the sandbox's dockerfile: allow('${host}') lets a build reach it.`,
	'no-host-name': (host) =>
		`${host} isn't a host name, and the network of the sandbox's dockerfile allows hosts by name: reach it by its name.`,
}

/**
 * What a build of a sandbox with the network `rules` may reach by name: a host they allow and
 * don't deny. The proxy asks it before it looks the name up, and then refuses this machine and
 * its local networks whatever the name.
 */
export function buildNetworkCheck(rules: readonly BuildNetworkRule[]): CheckHost {
	return (host) => {
		if (rules.length === 0) return { allowed: false, reason: "the sandbox's dockerfile has no network, so a build reaches nothing." }
		const decision = buildNetworkDecision(rules, host)
		// Name the host as the rules match it, lower case without a root dot, so the allow advice is one a
		// dockerfile takes; an address stays as it came.
		return decision.allowed ? decision : { allowed: false, reason: refusalReasons[decision.because](matchableHost(host) ?? host) }
	}
}
