import { connect, type Socket } from 'node:net'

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
