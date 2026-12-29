import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import type { BuildDestination, CheckDestination, CheckHost, DestinationDecision } from './build-destination.mts'
import { messageOf } from './message-of.mts'
import type { ProxyContext } from './proxy-context.mts'
import { badGateway, forbidden } from './proxy-status.mts'

/** Where a destination the check allowed is reached, or why it isn't, with the status that says so. */
export type ProxyDecision = { readonly addresses: readonly string[] } | { readonly refused: string; readonly status: ProxyRefusalStatus }

/** The status a refusal answers with: refused by a check, or not reachable. */
type ProxyRefusalStatus = typeof forbidden | typeof badGateway

/** The addresses a host resolves to, or why it resolves to none. */
type AddressLookup = { readonly addresses: readonly string[] } | { readonly problem: string }

/** What a check decided, or why it failed to decide. */
type CheckOutcome = { readonly decision: DestinationDecision } | { readonly problem: string }

/**
 * What {@link destinationDecider} decides with: the proxy's own options, with an abort signal that
 * also aborts once it closes, and where it logs and keeps a refusal.
 */
export interface DeciderOptions extends Pick<ProxyContext, 'refuse'> {
	readonly checkHost: CheckHost
	readonly checkDestination: CheckDestination
	readonly log: (line: string) => void
	readonly abortSignal: AbortSignal
}

/**
 * How the proxy decides on a destination: it asks the host check, then resolves the name itself,
 * then asks the destination check, and logs each refusal, and each destination reached the first
 * time. A name the host check refuses is never looked up. The addresses it answers with are the
 * ones checked, so a name that resolves elsewhere later is never reached. A name that can't be
 * looked up, or a check that fails, refuses the destination as one that can't be reached; a check
 * the proxy's closing stopped isn't logged, as it refused nothing.
 */
export function destinationDecider(options: DeciderOptions): ProxyContext['decide'] {
	const reached = new Set<string>()
	return async (host, port) => {
		const destination = `${host}:${String(port)}`
		const refuse = (reason: string, status: ProxyRefusalStatus): ProxyDecision => {
			// A refusal once the proxy is closing comes from the closing, not from the build, so it isn't logged.
			if (!options.abortSignal.aborted) options.refuse(`Refused ${destination}: ${reason}`)
			return { refused: reason, status }
		}
		const hostChecked = checkedHost(options, host, port)
		if ('problem' in hostChecked) return refuse(hostChecked.problem, badGateway)
		if (!hostChecked.decision.allowed) return refuse(hostChecked.decision.reason, forbidden)
		const lookedUp = await addressesOf(host)
		if ('problem' in lookedUp) return refuse(lookedUp.problem, badGateway)
		const checked = await checkedDecision(options, { host, port, addresses: lookedUp.addresses })
		if ('problem' in checked) return refuse(checked.problem, badGateway)
		if (!checked.decision.allowed) return refuse(checked.decision.reason, forbidden)
		if (!reached.has(destination)) {
			reached.add(destination)
			options.log(`Reached ${destination}.`)
		}
		return { addresses: lookedUp.addresses }
	}
}

/** What the host check decided on `host`, or why it failed to. */
function checkedHost(options: DeciderOptions, host: string, port: number): CheckOutcome {
	try {
		return { decision: options.checkHost(host, port) }
	} catch (error) {
		return { problem: `The host check failed: ${messageOf(error)}` }
	}
}

/** What the check decided on `destination`, or why it failed to: it may also throw before it returns a promise. */
async function checkedDecision(options: DeciderOptions, destination: BuildDestination): Promise<CheckOutcome> {
	try {
		return { decision: await options.checkDestination(destination, options.abortSignal) }
	} catch (error) {
		return { problem: `The destination check failed: ${messageOf(error)}` }
	}
}

/** The addresses `host` resolves to here, or why it resolves to none. An address is its own. */
async function addressesOf(host: string): Promise<AddressLookup> {
	if (isIP(host) !== 0) return { addresses: [host] }
	try {
		const addresses = (await lookup(host, { all: true })).map((entry) => entry.address)
		return addresses.length === 0 ? { problem: `${host} has no address.` } : { addresses }
	} catch (error) {
		return { problem: `${host} can't be looked up: ${messageOf(error)}` }
	}
}
