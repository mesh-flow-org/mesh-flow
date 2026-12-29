import type { HostNameReading } from './host-name-reading.mts'
import { httpHostIn } from './http-host-header.mts'
import { handshakeRecord, serverNameIn } from './tls-server-name.mts'

export type { HostNameReading } from './host-name-reading.mts'

/**
 * The host a client names in its first bytes over a tunnel: the server name of a TLS ClientHello,
 * or the `Host` header of a plain HTTP request. A backend that resolves names itself tunnels to an
 * address, and this is the name it resolved.
 */
export function hostNameIn(bytes: Buffer): HostNameReading {
	if (bytes.length === 0) return { incomplete: true }
	if (bytes[0] === handshakeRecord) return serverNameIn(bytes)
	return httpHostIn(bytes)
}
