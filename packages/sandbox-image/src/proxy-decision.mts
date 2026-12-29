import { lookup } from 'node:dns/promises'
import { connect, isIP, type Socket } from 'node:net'
import type { CheckDestination } from './build-destination.mts'
import { messageOf } from './message-of.mts'

/** Where a destination the check allowed is reached, or why it isn't. */
export type ProxyDecision =
	| { readonly addresses: readonly string[] }
	| { readonly refused: string; readonly status: 'forbidden' | 'unreachable' }

/** What the proxy's two kinds of connection share: how they decide, and when they have to stop. */
export interface ProxyContext {
	/** Looks the host up, asks the check, and logs what it decided. */
	readonly decide: (host: string, port: number) => Promise<ProxyDecision>
	/** Aborted once the proxy closes: nothing new is opened, and what is open is dropped. */
	readonly stopping: AbortSignal
}

/** What {@link destinationDecider} decides with. */
export interface DeciderOptions {
	readonly checkDestination: CheckDestination
	readonly log: (line: string) => void
	readonly abortSignal: AbortSignal
}

/**
 * How the proxy decides on a destination: it resolves the host itself, asks the check, and logs
 * each refusal, and each destination reached the first time. The addresses it answers with are the
 * ones checked, so a name that resolves elsewhere later is never reached.
 */
export function destinationDecider(options: DeciderOptions): ProxyContext['decide'] {
	const reached = new Set<string>()
	return async (host, port) => {
		const destination = `${host}:${String(port)}`
		const addresses = await addressesOf(host)
		if (!('addresses' in addresses)) return { refused: addresses.problem, status: 'unreachable' }
		const decision = await options.checkDestination({ host, port, addresses: addresses.addresses }, options.abortSignal)
		if (!decision.allowed) {
			options.log(`Refused ${destination}: ${decision.reason}`)
			return { refused: decision.reason, status: 'forbidden' }
		}
		if (!reached.has(destination)) {
			reached.add(destination)
			options.log(`Reached ${destination}.`)
		}
		return { addresses: addresses.addresses }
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

/**
 * A connection to the first of `addresses` that answers on `port`, in order, or the error of the
 * last. Aborting `abortSignal` drops it, also once it's open.
 */
export async function connectToFirst(addresses: readonly string[], port: number, abortSignal: AbortSignal): Promise<Socket> {
	let lastError: unknown = new Error('There is no address to connect to.')
	for (const address of addresses) {
		abortSignal.throwIfAborted()
		const socket = connect({ host: address, port, signal: abortSignal })
		try {
			await new Promise<void>((resolve, reject) => {
				socket.once('connect', resolve)
				socket.once('error', reject)
			})
			return socket
		} catch (error) {
			socket.destroy()
			lastError = error
		}
	}
	throw lastError
}
