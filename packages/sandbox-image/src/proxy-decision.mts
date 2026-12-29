import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import type { BuildDestination, DestinationDecision } from './build-destination.mts'
import type { BuildProxyOptions } from './build-proxy.mts'
import { messageOf } from './message-of.mts'
import type { ProxyContext } from './proxy-context.mts'
import { badGateway, forbidden } from './proxy-status.mts'

/** Where a destination the check allowed is reached, or why it isn't, with the status that says so. */
export type ProxyDecision =
	| { readonly addresses: readonly string[] }
	| { readonly refused: string; readonly status: typeof forbidden | typeof badGateway }

/** What {@link destinationDecider} decides with: the proxy's own options, with a signal that also aborts once it closes. */
export type DeciderOptions = Pick<BuildProxyOptions, 'checkDestination' | 'log' | 'abortSignal'>

/**
 * How the proxy decides on a destination: it resolves the host itself, asks the check, and logs
 * each refusal, except one from a check the proxy's closing stopped, and each destination reached
 * the first time. The addresses it answers with are the ones checked, so a name that resolves
 * elsewhere later is never reached. A check that fails refuses the destination, as one that can't
 * be reached.
 */
export function destinationDecider(options: DeciderOptions): ProxyContext['decide'] {
	const reached = new Set<string>()
	return async (host, port) => {
		const destination = `${host}:${String(port)}`
		const lookedUp = await addressesOf(host)
		if ('problem' in lookedUp) return { refused: lookedUp.problem, status: badGateway }
		const checked = await checkedDecision(options, { host, port, addresses: lookedUp.addresses })
		if ('problem' in checked) {
			// A check stopped by the proxy closing refused nothing, so it isn't logged as a refusal.
			if (!options.abortSignal.aborted) options.log(`Refused ${destination}: ${checked.problem}`)
			return { refused: checked.problem, status: badGateway }
		}
		if (!checked.decision.allowed) {
			options.log(`Refused ${destination}: ${checked.decision.reason}`)
			return { refused: checked.decision.reason, status: forbidden }
		}
		if (!reached.has(destination)) {
			reached.add(destination)
			options.log(`Reached ${destination}.`)
		}
		return { addresses: lookedUp.addresses }
	}
}

/** What the check decided on `destination`, or why it failed to: it may also throw before it returns a promise. */
async function checkedDecision(
	options: DeciderOptions,
	destination: BuildDestination,
): Promise<{ readonly decision: DestinationDecision } | { readonly problem: string }> {
	try {
		return { decision: await options.checkDestination(destination, options.abortSignal) }
	} catch (error) {
		return { problem: `The check failed: ${messageOf(error)}` }
	}
}

/** The addresses `host` resolves to here, or why it resolves to none. An address is its own. */
async function addressesOf(host: string): Promise<{ readonly addresses: readonly string[] } | { readonly problem: string }> {
	if (isIP(host) !== 0) return { addresses: [host] }
	try {
		const addresses = (await lookup(host, { all: true })).map((entry) => entry.address)
		return addresses.length === 0 ? { problem: `${host} has no address.` } : { addresses }
	} catch (error) {
		return { problem: `${host} can't be looked up: ${messageOf(error)}` }
	}
}
