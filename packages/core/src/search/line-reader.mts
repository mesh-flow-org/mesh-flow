import { createReadStream } from 'node:fs'

/** Why a file can't be searched. */
export type Unsearchable = 'binary' | 'line too long'

/** The next lines of a file, or why it can't be searched after all. */
export type LineBatch = readonly string[] | Unsearchable

/**
 * The most characters of one line. A line is matched whole, so this is all of a file that has to fit
 * in memory, and Node can't hold a text of every size.
 */
export const maxSearchedLineLength = 100_000_000

/** Marks a file as Unicode, and isn't part of its first line. */
const byteOrderMark = /^\uFEFF/u

const lineBreak = /\r\n|\n|\r/u

/**
 * Reads a text file a piece at a time, so its size doesn't matter, and gives the lines each piece
 * completes. It ends at the first sign that the file isn't text, or has a line of over
 * {@link maxSearchedLineLength} characters.
 */
export async function* readLines(file: string, abortSignal: AbortSignal): AsyncGenerator<LineBatch> {
	/** The start of a line whose end isn't read yet. */
	let unfinished = ''
	/** A carriage return a piece ended with: it's one line break with a newline that may come next. */
	let heldBack = ''
	let first = true
	for await (const piece of createReadStream(file, { encoding: 'utf8', signal: abortSignal })) {
		const read = first ? String(piece).replace(byteOrderMark, '') : String(piece)
		first = false
		if (read.includes('\0')) {
			yield 'binary'
			return
		}
		const text = `${heldBack}${read}`
		heldBack = text.endsWith('\r') ? '\r' : ''
		const [start = '', ...rest] = text.slice(0, text.length - heldBack.length).split(lineBreak)
		// Added to the line without searching it again, so a long line takes no longer per character.
		const lines = [unfinished + start, ...rest]
		unfinished = lines.pop() ?? ''
		if (unfinished.length > maxSearchedLineLength) {
			yield 'line too long'
			return
		}
		if (lines.length > 0) yield lines
	}
	// What comes after the last line break is only a line when there's something in it.
	if (unfinished !== '' || heldBack !== '') yield [unfinished]
}
