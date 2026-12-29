import { BlockList, isIP } from 'node:net'

/** Where a build step wants to go: the host it named, and the addresses that host resolved to. */
export interface BuildDestination {
	/** The host the step named, such as `deb.debian.org`, or an address it named itself. */
	readonly host: string
	/** The port it wants on that host. */
	readonly port: number
	/** What the host resolved to on the engine's machine, which the proxy connects to if it's allowed. */
	readonly addresses: readonly string[]
}

/** Whether a build step may reach a destination, and why not. */
export type DestinationDecision = { readonly allowed: true } | { readonly allowed: false; readonly reason: string }

/**
 * Decides whether a build step may reach a host by its name alone, before the proxy looks it up,
 * so a name refused here is never looked up: a lookup alone could carry data out.
 */
export type CheckHost = (host: string, port: number) => DestinationDecision

/** A host check that leaves every name to the destination check. */
export const anyHost: CheckHost = () => ({ allowed: true })

/** Decides whether a build step may reach a destination: the one place to scan and block it. */
export type CheckDestination = (destination: BuildDestination, abortSignal: AbortSignal) => Promise<DestinationDecision>

/**
 * Subnets that aren't the internet: the engine's machine, its local networks, link-local, shared and
 * benchmarking address space, IETF protocol assignments, multicast, the unspecified address, the
 * IPv6 forms that hold an IPv4 address (`::/96`, which also takes the unspecified address and
 * loopback, and `::ffff:0:0:0/96`), those that reach IPv4 through a gateway (NAT64, 6to4, its relay
 * address and Teredo), and the old IPv6 site-local range. A build that reached them could talk to
 * the engine's own ports, or to services on the network the engine runs in.
 */
const localSubnets: readonly (readonly [address: string, prefix: number, family: 'ipv4' | 'ipv6'])[] = [
	['0.0.0.0', 8, 'ipv4'],
	['10.0.0.0', 8, 'ipv4'],
	['100.64.0.0', 10, 'ipv4'],
	['127.0.0.0', 8, 'ipv4'],
	['169.254.0.0', 16, 'ipv4'],
	['172.16.0.0', 12, 'ipv4'],
	['192.0.0.0', 24, 'ipv4'],
	['192.88.99.0', 24, 'ipv4'],
	['192.168.0.0', 16, 'ipv4'],
	['198.18.0.0', 15, 'ipv4'],
	['224.0.0.0', 3, 'ipv4'],
	['::', 96, 'ipv6'],
	['::ffff:0:0:0', 96, 'ipv6'],
	['64:ff9b::', 96, 'ipv6'],
	['64:ff9b:1::', 48, 'ipv6'],
	['2001::', 32, 'ipv6'],
	['2002::', 16, 'ipv6'],
	['fc00::', 7, 'ipv6'],
	['fe80::', 10, 'ipv6'],
	['fec0::', 10, 'ipv6'],
	['ff00::', 8, 'ipv6'],
]

/** The {@link localSubnets} as a block list. */
const localAddresses = blockListOf(localSubnets)

/** A block list of `subnets`. */
function blockListOf(subnets: typeof localSubnets): BlockList {
	const blockList = new BlockList()
	for (const [address, prefix, family] of subnets) blockList.addSubnet(address, prefix, family)
	return blockList
}

/** An IPv4 address written as IPv6, such as `::ffff:127.0.0.1`, with the IPv4 address in it. */
const ipv4MappedIpv6 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i

/**
 * Whether `address` is on the engine's machine or a local network rather than on the internet. Text
 * that isn't an IP address counts as local, so nothing unchecked gets through.
 */
export function isLocalAddress(address: string): boolean {
	const family = isIP(address)
	if (family === 0) return true
	const mapped = ipv4MappedIpv6.exec(address)?.[1]
	if (mapped !== undefined) return localAddresses.check(mapped, 'ipv4')
	return localAddresses.check(address, family === 4 ? 'ipv4' : 'ipv6')
}

/**
 * The default check: a build reaches the internet, and nothing on the engine's machine or its local
 * networks. Blocklists of known-bad hosts and addresses go in a check of their own, in front of it.
 */
export const internetOnly: CheckDestination = (destination) => {
	const local = destination.addresses.find(isLocalAddress)
	return Promise.resolve(
		local === undefined
			? { allowed: true }
			: { allowed: false, reason: `${destination.host} is ${local}, on the engine's machine or a local network.` },
	)
}
