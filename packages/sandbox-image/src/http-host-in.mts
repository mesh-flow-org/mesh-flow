import type { HostNameReading } from './host-name-reading.mts'

/** Where a line of an HTTP request's head ends. */
const lineEnd = '\r\n'

/** Where an HTTP request's head ends: an empty line. */
const headEnd = `${lineEnd}${lineEnd}`

/** An HTTP/1 request line: a method, a target and the version. */
const requestLine = /^[A-Z]+ \S+ HTTP\/1\.[01]$/

/** What a request line can be before all of it has arrived: a method, then up to two words after a space each. */
const partialRequestLine = /^[A-Z]*(?: \S*(?: \S*)?)?\r?$/

/** The port a `Host` header may end with. */
const portSuffix = /:\d+$/

/** Text without spaces and control characters, as a host is, so it can go in a line of a log. */
const hostText = /^[\x21-\x7e]+$/

/**
 * The `Host` header of the plain HTTP request that `bytes` start with. A request that has only
 * partly arrived, even within its request line, needs more bytes, since TCP may split it anywhere.
 */
export function httpHostIn(bytes: Buffer): HostNameReading {
	const text = bytes.toString('latin1')
	const firstLineEnd = text.indexOf(lineEnd)
	if (firstLineEnd === -1) return partialRequestLine.test(text) ? { incomplete: true } : { none: true }
	if (!requestLine.test(text.slice(0, firstLineEnd))) return { none: true }
	const end = text.indexOf(headEnd)
	if (end === -1) return { incomplete: true }
	for (const line of text.slice(firstLineEnd + lineEnd.length, end).split(lineEnd)) {
		const separator = line.indexOf(':')
		if (separator === -1) continue
		if (line.slice(0, separator).trim().toLowerCase() !== 'host') continue
		const name = line
			.slice(separator + 1)
			.trim()
			.replace(portSuffix, '')
		return hostText.test(name) ? { name } : { none: true }
	}
	return { none: true }
}
