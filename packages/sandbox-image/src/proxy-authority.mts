import { isIP } from 'node:net'

/** Where a `CONNECT` goes: a host, or an address, and a port. */
export interface ProxyAuthority {
	readonly host: string
	readonly port: number
}

/** The largest TCP port. */
const maximumPort = 65_535

/** A `CONNECT` target: a host or an IPv4 address, or an IPv6 address in brackets, then `:` and a port. */
const authorityPattern = /^(?:\[([0-9a-f:.]+)\]|([a-z0-9.-]+)):(\d{1,5})$/i

/**
 * The host and port of a `CONNECT` request's target, such as `deb.debian.org:443` or
 * `[2001:db8::1]:80`, or `undefined` for one that isn't a host and port.
 */
export function parseAuthority(authority: string): ProxyAuthority | undefined {
	const [, bracketed, name, portText] = authorityPattern.exec(authority) ?? []
	const port = Number(portText)
	if (portText === undefined || port < 1 || port > maximumPort) return undefined
	if (bracketed !== undefined) return isIP(bracketed) === 6 ? { host: bracketed, port } : undefined
	return name === undefined ? undefined : { host: name.toLowerCase(), port }
}

/** An IPv6 address in brackets, as a URL's host writes it. */
const bracketedAddress = /^\[(.*)\]$/

/** `host` without the brackets a URL puts around an IPv6 address. */
export function unbracketed(host: string): string {
	return host.replace(bracketedAddress, '$1')
}
