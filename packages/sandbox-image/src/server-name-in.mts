import { byteReader } from './byte-reader.mts'
import type { HostNameReading } from './host-name-reading.mts'

/** A TLS record that carries a handshake message. */
export const handshakeRecord = 0x16

/** How long a TLS record header is: type, version and length. */
export const recordHeaderLength = 5

/** The most a TLS record holds after its header: 16 KiB. */
export const maximumRecordLength = 16 * 1024

/** Where a TLS record header holds the record's length, after its type and version. */
const recordLengthOffset = 3

/** The handshake message a TLS client opens with. */
const clientHello = 0x01

/** The TLS extension that names the server: server_name. */
const serverNameExtension = 0x0000

/** A server_name entry that is a host name. */
const hostNameEntry = 0x00

/** How long a handshake message header is: type and a 24-bit length. */
const handshakeHeaderLength = 4

/** How long a ClientHello's version and random are, before its session id. */
const versionAndRandomLength = 34

/**
 * The server name of the TLS ClientHello that `bytes` start with. Only its first record is read,
 * which holds the whole ClientHello as clients send it.
 */
export function serverNameIn(bytes: Buffer): HostNameReading {
	if (bytes.length < recordHeaderLength) return { incomplete: true }
	const recordEnd = recordHeaderLength + bytes.readUInt16BE(recordLengthOffset)
	if (bytes.length < recordEnd) return { incomplete: true }
	const record = bytes.subarray(recordHeaderLength, recordEnd)
	if (record[0] !== clientHello) return { none: true }
	const reader = byteReader(record, handshakeHeaderLength + versionAndRandomLength)
	// The session id, the cipher suites and the compression methods, each after its length.
	reader.skip(reader.oneByteNumber())
	reader.skip(reader.twoByteNumber())
	reader.skip(reader.oneByteNumber())
	const extensionsEnd = reader.twoByteNumber() + reader.offset()
	while (reader.offset() < extensionsEnd) {
		const type = reader.twoByteNumber()
		const length = reader.twoByteNumber()
		if (type !== serverNameExtension) {
			reader.skip(length)
			continue
		}
		const listEnd = reader.twoByteNumber() + reader.offset()
		while (reader.offset() < listEnd) {
			const entryType = reader.oneByteNumber()
			const name = reader.text(reader.twoByteNumber())
			if (entryType === hostNameEntry && name !== undefined) return { name }
		}
	}
	return { none: true }
}
