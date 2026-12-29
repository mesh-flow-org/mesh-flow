import type { IncomingMessage } from 'node:http'
import { isIP } from 'node:net'
import type { Duplex } from 'node:stream'
import { messageOf } from './message-of.mts'
import { parseAuthority } from './proxy-authority.mts'
import { connectToFirst } from './proxy-connect.mts'
import type { ProxyContext } from './proxy-context.mts'
import { nameInFirstBytes } from './proxy-first-bytes.mts'
import { badGateway, badRequest, connectionEstablished, refusedTunnel, statusLine } from './proxy-status.mts'

/** The answer that opens a tunnel. */
const tunnelOpened = `${statusLine(connectionEstablished)}\r\n`

/**
 * Answers a `CONNECT`: decides on its target, connects to the checked address, and then copies
 * both ways until either side ends. A client that goes away first leaves nothing open.
 *
 * A tunnel to an address, as a backend that resolves names itself asks for, opens first: the name
 * the client then sends in it, in its TLS ClientHello or its HTTP `Host`, is what is checked,
 * resolved here and connected to. The address the client asked for is never used, so a client that
 * names an allowed host only ever reaches that host's servers. Only the first bytes are read, so a
 * later request in the same tunnel, or one inside TLS, may name another site those servers serve,
 * as on a shared CDN: an allowed name is as wide as its servers. Such a tunnel is refused by
 * dropping it, as it has already been answered.
 */
export function tunnel(request: IncomingMessage, client: Duplex, head: Buffer, context: ProxyContext): void {
	// A client that goes away mid-tunnel is its own business, not an error of the proxy's.
	client.on('error', () => undefined)
	// An abort listener added once the proxy has stopped never runs, so drop the client now.
	if (context.closeAbortSignal.aborted) {
		client.destroy()
		return
	}
	// The server no longer holds a tunnel's socket, so the proxy drops it itself when it stops.
	const drop = () => client.destroy()
	context.closeAbortSignal.addEventListener('abort', drop, { once: true })
	const clientGoneAbortController = new AbortController()
	client.once('close', () => {
		context.closeAbortSignal.removeEventListener('abort', drop)
		clientGoneAbortController.abort()
	})
	const target = parseAuthority(request.url ?? '')
	if (target === undefined) {
		client.end(refusedTunnel(badRequest, 'CONNECT takes a host and a port, such as deb.debian.org:443.'))
		return
	}
	const tunnelAbortSignal = AbortSignal.any([context.closeAbortSignal, clientGoneAbortController.signal])
	// Read anew after each wait: the client or the proxy may have gone meanwhile.
	const hasLeft = () => tunnelAbortSignal.aborted
	const toAddress = isIP(target.host) !== 0
	const refuse = (status: number, message: string) => {
		if (toAddress) client.destroy()
		else client.end(refusedTunnel(status, message))
	}
	void (async () => {
		if (toAddress) client.write(tunnelOpened)
		const named = toAddress ? await nameInFirstBytes(client, head, tunnelAbortSignal) : { name: target.host, firstBytes: head }
		if (hasLeft()) return
		if ('problem' in named) {
			context.refuse(`Refused a connection to port ${String(target.port)}: ${named.problem}`)
			client.destroy()
			return
		}
		const decision = await context.decide(named.name, target.port)
		if (hasLeft()) return
		if ('refused' in decision) {
			refuse(decision.status, decision.refused)
			return
		}
		const upstream = await connectToFirst(decision.addresses, target.port, tunnelAbortSignal).catch((error: unknown) => {
			refuse(badGateway, messageOf(error))
			return undefined
		})
		if (upstream === undefined) return
		// An upstream that fails closes too, which drops the client.
		upstream.on('error', () => undefined)
		upstream.once('close', () => {
			// One that ended may have left bytes the client is still to read, so the client closes when it's
			// done. What it still sends is read and dropped: unread, it would reset the connection.
			if (upstream.readableEnded) client.end().resume()
			else drop()
		})
		if (!toAddress) client.write(tunnelOpened)
		if (named.firstBytes.length > 0) upstream.write(named.firstBytes)
		upstream.pipe(client)
		client.pipe(upstream)
		client.resume()
	})()
}
