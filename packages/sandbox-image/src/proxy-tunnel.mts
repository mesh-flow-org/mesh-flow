import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { messageOf } from './message-of.mts'
import { parseAuthority } from './proxy-authority.mts'
import { connectToFirst, type ProxyContext } from './proxy-decision.mts'
import { badGateway, badRequest, connectionEstablished, forbidden, refusedTunnel, statusLine } from './proxy-status.mts'

/**
 * Answers a `CONNECT`: decides on its target, connects to the checked address, and then copies
 * both ways until either side ends. A client that goes away first leaves nothing open.
 */
export function tunnel(request: IncomingMessage, client: Duplex, head: Buffer, context: ProxyContext): void {
	// A client that goes away mid-tunnel is its own business, not an error of the proxy's.
	client.on('error', () => undefined)
	// The server no longer holds a tunnel's socket, so the proxy drops it itself when it stops.
	const drop = () => client.destroy()
	context.stopping.addEventListener('abort', drop, { once: true })
	client.once('close', () => {
		context.stopping.removeEventListener('abort', drop)
	})
	const target = parseAuthority(request.url ?? '')
	if (target === undefined) {
		client.end(refusedTunnel(badRequest, 'CONNECT takes a host and a port, such as deb.debian.org:443.'))
		return
	}
	void (async () => {
		const decision = await context.decide(target.host, target.port)
		if (client.destroyed || context.stopping.aborted) return
		if ('refused' in decision) {
			client.end(refusedTunnel(decision.status === 'forbidden' ? forbidden : badGateway, decision.refused))
			return
		}
		const gone = new AbortController()
		client.once('close', () => {
			gone.abort()
		})
		const upstream = await connectToFirst(decision.addresses, target.port, AbortSignal.any([context.stopping, gone.signal])).catch(
			(error: unknown) => {
				client.end(refusedTunnel(badGateway, messageOf(error)))
				return undefined
			},
		)
		if (upstream === undefined) return
		upstream.on('error', () => {
			client.destroy()
		})
		upstream.once('close', () => client.destroy())
		client.write(`${statusLine(connectionEstablished)}\r\n`)
		if (head.length > 0) upstream.write(head)
		upstream.pipe(client)
		client.pipe(upstream)
	})()
}
