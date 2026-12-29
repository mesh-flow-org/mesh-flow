/** A place in a Dockerfile: a line and a character in it, both counted from 0. */
export interface DockerfilePosition {
	readonly line: number
	readonly character: number
}

/** A stretch of a Dockerfile, from `start` up to `end`. */
export interface DockerfileRange {
	readonly start: DockerfilePosition
	readonly end: DockerfilePosition
}

/** How a line goes on to the next one: a backslash at its end, the default escape character. */
const lineContinuation = /\\[ \t]*$/

/** A comment line, which a continued instruction skips. */
const commentLine = /^[ \t]*#/

/** A line that ends in more than one backslash. */
const doubleBackslashEnd = /\\\\[ \t]*$/

/** Whether a line, not a comment, ends in two backslashes or more. */
export function endsInTwoBackslashes(line: string): boolean {
	return !commentLine.test(line) && doubleBackslashEnd.test(line)
}

/** The lines of a Dockerfile, without their line ends: `\r\n`, `\n` or `\r`, as the parser reads them. */
export function dockerfileLines(text: string): readonly string[] {
	return text.split(/\r\n|\r|\n/)
}

/** The text of `range` in `lines`, as written: with its quotes, escapes and line continuations. */
export function textIn(lines: readonly string[], range: DockerfileRange): string {
	const { start, end } = range
	if (start.line === end.line) return (lines[start.line] ?? '').slice(start.character, end.character)
	const first = (lines[start.line] ?? '').slice(start.character)
	const middle = lines.slice(start.line + 1, end.line)
	const last = (lines[end.line] ?? '').slice(0, end.character)
	return [first, ...middle, last].join('\n')
}

/**
 * The continued lines of an instruction joined into one, as a Docker build joins them: each
 * backslash at a line's end and its line end taken out, and the blank lines and comment lines in
 * between left out, also when a comment is indented.
 */
export function joinContinuations(text: string): string {
	const parts: string[] = []
	let continued = false
	for (const line of dockerfileLines(text)) {
		if (continued && (line.trim() === '' || commentLine.test(line))) continue
		if (parts.length > 0 && !continued) break
		continued = lineContinuation.test(line)
		parts.push(continued ? line.replace(lineContinuation, '') : line)
	}
	return parts.join('')
}
