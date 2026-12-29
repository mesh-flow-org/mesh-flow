import { buildNetworkAllows, type BuildNetworkRule } from '@mesh-flow/protocol'
import { internetOnly, type CheckDestination } from '@mesh-flow/sandbox-image'

/**
 * What a build of a sandbox with the network `rules` may reach: a host they allow and don't deny,
 * and then only on the internet, never on this machine or its local networks.
 */
export function buildNetworkCheck(rules: readonly BuildNetworkRule[]): CheckDestination {
	return (destination, abortSignal) => {
		if (buildNetworkAllows(rules, destination.host)) return internetOnly(destination, abortSignal)
		const reason =
			rules.length === 0
				? "the sandbox's dockerfile has no network, so a build reaches nothing."
				: `${destination.host} isn't allowed by the network of the sandbox's dockerfile: allow('${destination.host}') lets a build reach it.`
		return Promise.resolve({ allowed: false, reason })
	}
}
