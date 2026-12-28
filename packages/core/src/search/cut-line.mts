/** The most characters of a line a result keeps, so a minified file doesn't fill the agent's context. */
export const maxLineLength = 300

/** `line`, or the part of a very long one around `at`. */
export function cutLine(line: string, at = 0): string {
	if (line.length <= maxLineLength) return line
	const start = Math.max(0, Math.min(at - Math.floor(maxLineLength / 2), line.length - maxLineLength))
	const end = start + maxLineLength
	return `${start === 0 ? '' : '…'}${line.slice(start, end).toWellFormed()}${end === line.length ? '' : '…'}`
}
