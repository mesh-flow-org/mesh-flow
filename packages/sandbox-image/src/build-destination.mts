import { BlockList, isIP } from 'node:net'

/** Where a build step wants to go: the host it named, and the addresses that host resolved to. */
export interface BuildDestination {
	readonly host: string
	readonly port: number
	readonly addresses: readonly string[]
}

/** Whether a build step may reach a destination, and why not. */
export type DestinationCheck = { readonly allowed: true } | { readonly allowed: false; readonly reason: string }

/** Decides whether a build step may reach a destination: the one place to scan and block it. */
export type CheckDestination = (destination: BuildDestination, abortSignal: AbortSignal) => Promise<DestinationCheck>

/**
 * Addresses that aren't the internet: this machine, its local networks, link-local and shared
 * address space, multicast and the unspecified address. A build that reached them could talk to
 * the engine's own ports, or to services on the network the engine runs in.
 */
function localAddresses(): BlockList {
	const list = new BlockList()
	const subnets: readonly (readonly [string, number, 'ipv4' | 'ipv6'])[] = [
		['0.0.0.0', 8, 'ipv4'],
		['10.0.0.0', 8, 'ipv4'],
		['100.64.0.0', 10, 'ipv4'],
		['127.0.0.0', 8, 'ipv4'],
		['169.254.0.0', 16, 'ipv4'],
		['172.16.0.0', 12, 'ipv4'],
		['192.168.0.0', 16, 'ipv4'],
		['224.0.0.0', 3, 'ipv4'],
		['::', 128, 'ipv6'],
		['::1', 128, 'ipv6'],
		['fc00::', 7, 'ipv6'],
		['fe80::', 10, 'ipv6'],
		['ff00::', 8, 'ipv6'],
	]
	for (const [address, prefix, family] of subnets) list.addSubnet(address, prefix, family)
	return list
}

const notInternet = localAddresses()

/** Whether `address` is on this machine or a local network rather than on the internet. */
export function isLocalAddress(address: string): boolean {
	const family = isIP(address)
	if (family === 0) return true
	// An IPv4 address written as IPv6, such as `::ffff:127.0.0.1`, is checked as the IPv4 one.
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1]
	if (mapped !== undefined) return notInternet.check(mapped, 'ipv4')
	return notInternet.check(address, family === 4 ? 'ipv4' : 'ipv6')
}

/**
 * The default check: a build reaches the internet, and nothing on this machine or its local
 * networks. Blocklists of known-bad hosts and addresses go in a check of their own, in front of it.
 */
export const internetOnly: CheckDestination = (destination) => {
	const local = destination.addresses.find(isLocalAddress)
	return Promise.resolve(
		local === undefined
			? { allowed: true }
			: { allowed: false, reason: `${destination.host} is ${local}, on this machine or a local network.` },
	)
}
