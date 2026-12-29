/** Reads big-endian numbers and text from bytes, in order. */
export interface ByteReader {
	/** Where the next read starts. */
	readonly offset: () => number
	/** Moves past `length` bytes. */
	readonly skip: (length: number) => void
	/** The next byte as a number, or 0 past the end. */
	readonly oneByteNumber: () => number
	/** The next two bytes as a big-endian number, or 0 past the end. */
	readonly twoByteNumber: () => number
	/** The next `length` bytes as ASCII text, or `undefined` past the end. */
	readonly text: (length: number) => string | undefined
}

/** A reader of `bytes` from `start` on. Past the end it reads zeros, so a cut-off message reads as nothing. */
export function byteReader(bytes: Buffer, start: number): ByteReader {
	let offset = start
	const take = (length: number) => {
		const taken = bytes.subarray(offset, offset + length)
		offset += length
		return taken
	}
	return {
		offset: () => offset,
		skip: (length) => {
			offset += length
		},
		oneByteNumber: () => take(1)[0] ?? 0,
		twoByteNumber: () => {
			const taken = take(2)
			return taken.length === 2 ? taken.readUInt16BE(0) : 0
		},
		text: (length) => {
			const taken = take(length)
			return taken.length === length ? taken.toString('ascii') : undefined
		},
	}
}
