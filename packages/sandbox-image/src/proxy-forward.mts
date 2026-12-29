import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Socket } from 'node:net'
import { pipeline } from 'node:stream/promises'
import { messageOf } from './message-of.mts'
import { connectToFirst } from './proxy-connect.mts'
import type { ProxyContext } from './proxy-context.mts'
import { badGateway, badRequest, plainText } from './proxy-status.mts'
import { unbracketed } from './unbracketed.mts'

/** The port of a plain HTTP request that names none. */
const httpPort = 80

/** The lowest status of a whole answer: one below it only announces an answer, or isn't a status at all. */
const lowestAnswerStatus = 200

/** Headers that are for the proxy or this one connection, and never go on to the destination. */
const hopByHopHeaders = new Set([
	'connection',
	'keep-alive',
	'proxy-authenticate',
	'proxy-authorization',
	'proxy-connection',
	'te',
	'trailer',
	'transfer-encoding',
	'upgrade',
])

/**
 * Forwards a plain HTTP request in absolute form, such as `GET http://deb.debian.org/debian/`, to
 * the first checked address of its host that answers, on a connection of its own. The `Host` it
 * sends is the one the URL names, which is the one checked, whatever the client's own `Host` said.
 * A body the client sent in chunks goes on in chunks, whatever the method, so it can't pass for a
 * request of its own. An upstream that fails before it answers, or answers with something that can't
 * be passed on, gets the client a 502; one that fails mid-answer cuts the client's answer off, so it
 * can't be taken for a whole one.
 */
export function forwardRequest(request: IncomingMessage, response: ServerResponse, context: ProxyContext): void {
	const target = request.url ?? ''
	const url = URL.canParse(target) ? new URL(target) : undefined
	if (url?.protocol !== 'http:') {
		response.writeHead(badRequest, plainText).end('Only CONNECT and plain HTTP requests in absolute form go through this proxy.\n')
		return
	}
	const host = unbracketed(url.hostname)
	const port = url.port === '' ? httpPort : Number(url.port)
	const fail = (error: unknown) => {
		// An answer that has started can only be cut off.
		if (response.headersSent) response.destroy()
		else response.writeHead(badGateway, plainText).end(`${messageOf(error)}\n`)
	}
	const forward = async () => {
		const decision = await context.decide(host, port)
		if (response.destroyed || context.closeAbortSignal.aborted) return
		if ('refused' in decision) {
			response.writeHead(decision.status, plainText).end(`${decision.refused}\n`)
			return
		}
		const clientGoneAbortController = new AbortController()
		response.once('close', () => {
			clientGoneAbortController.abort()
		})
		const upstreamAbortSignal = AbortSignal.any([context.closeAbortSignal, clientGoneAbortController.signal])
		let socket: Socket
		try {
			socket = await connectToFirst(decision.addresses, port, upstreamAbortSignal)
		} catch (error) {
			// The client may have gone while the proxy connected.
			if (!clientGoneAbortController.signal.aborted) fail(error)
			return
		}
		const transferEncoding = request.headers['transfer-encoding'] === undefined ? {} : { 'transfer-encoding': 'chunked' }
		const upstream = httpRequest(
			{
				// Its own connection, to the address it reached, never one kept from another request.
				createConnection: () => socket,
				method: request.method,
				path: `${url.pathname}${url.search}`,
				headers: { ...endToEndHeaders(request.headers), ...transferEncoding, host: url.host },
				signal: upstreamAbortSignal,
			},
			(upstreamResponse) => {
				passAnswerOn(upstreamResponse, response, fail)
			},
		)
		upstream.on('error', (error) => {
			// Once the answer has started, the pipeline cuts it off.
			if (!response.headersSent) fail(error)
		})
		// The rest of an upload the destination didn't wait for is read and dropped, so the client gets to the answer.
		upstream.once('close', () => {
			// Such as after a switch to another protocol, which is neither an answer nor an error.
			if (!response.headersSent) fail(new Error(`${host} closed the connection without an answer.`))
			request.unpipe(upstream)
			request.resume()
		})
		request.pipe(upstream)
	}
	forward().catch(fail)
}

/**
 * Answers the client with what the destination answered. The parser takes statuses and headers that
 * can't be written again, which `fail` answers for: thrown from here, they would end the engine.
 */
function passAnswerOn(answer: IncomingMessage, response: ServerResponse, fail: (error: unknown) => void): void {
	const { statusCode = 0 } = answer
	try {
		if (statusCode < lowestAnswerStatus) throw new Error(`The destination answered with status ${String(statusCode)}.`)
		response.writeHead(statusCode, endToEndHeaders(answer.headers))
	} catch (error) {
		answer.destroy()
		fail(error)
		return
	}
	// A pipeline destroys the client's answer when the destination's breaks off.
	pipeline(answer, response).catch(() => undefined)
}

/**
 * `headers` without the hop-by-hop ones, and without those its `connection` header names. The length
 * always goes on: without it, a body could pass for a request of its own.
 */
function endToEndHeaders(headers: IncomingHttpHeaders): IncomingHttpHeaders {
	const named = new Set((headers.connection ?? '').split(',').map((name) => name.trim().toLowerCase()))
	named.delete('content-length')
	return Object.fromEntries(Object.entries(headers).filter(([name]) => !hopByHopHeaders.has(name) && !named.has(name)))
}
