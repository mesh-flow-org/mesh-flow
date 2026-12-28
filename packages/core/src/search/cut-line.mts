/** The most characters of a line a result keeps, so a minified file doesn't fill the agent's context. */
export const maxLineLength = 300

/** `line`, or the part of a very long one around `at`. */
export function cutLine(line: string, at = 0): string {
	if (line.length <= maxLineLength) return copyOf(line)
	const start = Math.max(0, Math.min(at - Math.floor(maxLineLength / 2), line.length - maxLineLength))
	const end = start + maxLineLength
	return copyOf(`${start === 0 ? '' : '…'}${line.slice(start, end)}${end === line.length ? '' : '…'}`)
}

/**
 * The same text on its own. V8 keeps a part of a string as a view on the whole, so a short line would
 * hold on to all of the piece of the file it was read with. Half a character at a cut becomes `U+FFFD`.
 */
function copyOf(text: string): string {
	return Buffer.from(text).toString()
}
