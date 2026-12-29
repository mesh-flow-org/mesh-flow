import type { HostNameReading } from './host-name-reading.mts'
import { httpHostIn } from './http-host-in.mts'
import { handshakeRecord, serverNameIn } from './server-name-in.mts'

/** Text without spaces and control characters, as a host's name is, so it can go in a line of a log. */
const hostText = /^[\x21-\x7e]+$/

/**
 * The host a client names in its first bytes over a tunnel: the server name of a TLS ClientHello,
 * or the `Host` header of a plain HTTP request. A backend that resolves names itself tunnels to an
 * address, and this is the name it resolved. Text no host name can be names none.
 */
export function hostNameIn(bytes: Buffer): HostNameReading {
	if (bytes.length === 0) return { incomplete: true }
	const reading = bytes[0] === handshakeRecord ? serverNameIn(bytes) : httpHostIn(bytes)
	return 'name' in reading && !hostText.test(reading.name) ? { none: true } : reading
}
