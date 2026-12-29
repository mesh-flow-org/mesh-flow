/**
 * What the first bytes a client sends over a tunnel say about the host it wants: its name, that
 * more bytes are needed to tell, or that they name none.
 */
export type HostNameReading = { readonly name: string } | { readonly incomplete: true } | { readonly none: true }

/** A TLS record that carries a handshake message. */
const handshakeRecord = 0x16

/** The handshake message a TLS client opens with. */
const clientHello = 0x01

/** The TLS extension that names the server: server_name. */
const serverNameExtension = 0x0000

/** A server_name entry that is a host name. */
const hostNameEntry = 0x00

/** How long a TLS record header is: type, version and length. */
const recordHeaderLength = 5

/** How long a handshake message header is: type and a 24-bit length. */
const handshakeHeaderLength = 4

/** How long a ClientHello's version and random are, before its session id. */
const versionAndRandomLength = 34

/** Where an HTTP request's head ends. */
const headEnd = '\r\n\r\n'

/** The start of an HTTP/1 request line: a method, a space and a path. */
const requestLine = /^[A-Z]+ \S+ HTTP\/1\.[01]\r\n/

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

/** The server name of the TLS ClientHello that `bytes` start with. */
function serverNameIn(bytes: Buffer): HostNameReading {
	if (bytes.length < recordHeaderLength) return { incomplete: true }
	const recordEnd = recordHeaderLength + bytes.readUInt16BE(3)
	if (bytes.length < recordEnd) return { incomplete: true }
	const record = bytes.subarray(recordHeaderLength, recordEnd)
	if (record[0] !== clientHello) return { none: true }
	const reader = byteReader(record, handshakeHeaderLength + versionAndRandomLength)
	reader.skip(reader.byte())
	reader.skip(reader.short())
	reader.skip(reader.byte())
	const extensionsEnd = reader.short() + reader.offset()
	while (reader.offset() < extensionsEnd) {
		const type = reader.short()
		const length = reader.short()
		if (type !== serverNameExtension) {
			reader.skip(length)
			continue
		}
		const listEnd = reader.short() + reader.offset()
		while (reader.offset() < listEnd) {
			const entryType = reader.byte()
			const name = reader.text(reader.short())
			if (entryType === hostNameEntry && name !== undefined) return { name }
		}
	}
	return { none: true }
}

/** The `Host` header of the plain HTTP request that `bytes` start with. */
function httpHostIn(bytes: Buffer): HostNameReading {
	const text = bytes.toString('latin1')
	const end = text.indexOf(headEnd)
	if (end === -1) return requestLine.test(text) || /^[A-Z]*$/.test(text) ? { incomplete: true } : { none: true }
	if (!requestLine.test(text)) return { none: true }
	for (const line of text.slice(0, end).split('\r\n').slice(1)) {
		const separator = line.indexOf(':')
		if (line.slice(0, separator).trim().toLowerCase() !== 'host') continue
		const name = line
			.slice(separator + 1)
			.trim()
			.replace(/:\d+$/, '')
		return name === '' ? { none: true } : { name }
	}
	return { none: true }
}

/** Reads big-endian numbers and text from `bytes`, from `start` on; past the end it reads zeros. */
function byteReader(bytes: Buffer, start: number) {
	let offset = start
	const take = (length: number) => {
		const taken = bytes.subarray(offset, offset + length)
		offset += length
		return taken
	}
	return {
		offset: () => offset,
		skip: (length: number) => {
			offset += length
		},
		byte: () => take(1)[0] ?? 0,
		short: () => {
			const taken = take(2)
			return taken.length === 2 ? taken.readUInt16BE(0) : 0
		},
		text: (length: number) => {
			const taken = take(length)
			return taken.length === length ? taken.toString('ascii') : undefined
		},
	}
}
