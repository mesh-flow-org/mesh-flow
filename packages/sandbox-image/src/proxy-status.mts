import { STATUS_CODES } from 'node:http'

/** A request the proxy can't take: neither a `CONNECT` nor plain HTTP in absolute form. */
export const badRequest = 400

/** A destination the check refused. */
export const forbidden = 403

/** A destination that couldn't be looked up or reached, or whose check failed. */
export const badGateway = 502

/** A `CONNECT` tunnel that is open. */
export const connectionEstablished = 200

/** The header of an answer the proxy writes itself. */
export const plainText = { 'content-type': 'text/plain' } as const

/** The status line a `CONNECT` is answered with, written on the client's socket by hand. */
export function statusLine(status: number): string {
	const reason = status === connectionEstablished ? 'Connection Established' : (STATUS_CODES[status] ?? '')
	return `HTTP/1.1 ${String(status)} ${reason}\r\n`
}

/** A whole answer to a `CONNECT` that won't become a tunnel: its status, and `message` as plain text. */
export function refusedTunnel(status: number, message: string): string {
	const headers = Object.entries(plainText).map(([name, value]) => `${name}: ${value}\r\n`)
	return `${statusLine(status)}${headers.join('')}\r\n${message}\n`
}
