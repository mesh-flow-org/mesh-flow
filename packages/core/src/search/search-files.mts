import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { toPosix } from '../run/to-posix.mts'
import type { FileFilter } from './file-filter.mts'
import type { LineMatcher } from './line-matcher.mts'
import { mountedHeadings } from './markdown-headings.mts'

/** A line that matches, with the lines around it. */
export interface SearchHit {
	/** The file, absolute. */
	readonly path: string
	/** The line's number, from 1. */
	readonly line: number
	/** The line. A very long one is cut to the part around the match. */
	readonly text: string
	/** The line before it, if there is one. */
	readonly before: readonly string[]
	/** The line after it, if there is one. */
	readonly after: readonly string[]
	/** In Markdown, the headings it falls under, such as `## Setup > ### Database`. */
	readonly heading?: string
}

/** How many lines around a hit come with it, on either side. */
const contextLines = 1

/** The most characters of a line a hit keeps, so a minified file doesn't fill the agent's context. */
export const maxLineLength = 300

/** How many lines are matched before other work, such as an abort, gets a turn. */
export const linesPerTurn = 1000

/** The largest file that's searched, in bytes. A file is read whole, and Node can't hold every size as text. */
export const maxFileSize = 100_000_000

/** Marks a file as Unicode, and isn't part of its first line. */
const byteOrderMark = /^\uFEFF/u

const lineBreak = /\r\n|\n|\r/u

const markdownFile = /\.(?:md|markdown)$/iu

/**
 * The files in `folder` and its subfolders whose path in it `wanted` takes, absolute and sorted.
 * Links aren't followed, so nothing outside the folder is found.
 */
export async function filesIn(folder: string, wanted: FileFilter, abortSignal: AbortSignal): Promise<readonly string[]> {
	const files: string[] = []
	// Walked here, because `readdir`'s own `recursive` goes into links to folders.
	const folders = [folder]
	for (let current = folders.pop(); current !== undefined; current = folders.pop()) {
		abortSignal.throwIfAborted()
		for (const entry of await readdir(current, { withFileTypes: true })) {
			const found = path.join(current, entry.name)
			if (entry.isDirectory()) folders.push(found)
			else if (entry.isFile() && wanted(toPosix(path.relative(folder, found)))) files.push(found)
		}
	}
	return files.toSorted()
}

/** What reading files for a search gives. */
export interface SearchedFiles {
	readonly hits: readonly SearchHit[]
	/** The files that are too large to search. */
	readonly skipped: readonly string[]
}

/** The lines `match` finds in `files`, in order. Binary files hold none. */
export async function searchFiles(files: readonly string[], match: LineMatcher, abortSignal: AbortSignal): Promise<SearchedFiles> {
	const hits: SearchHit[] = []
	const skipped: string[] = []
	for (const file of files) {
		const { size } = await stat(file)
		if (size > maxFileSize) {
			skipped.push(file)
			continue
		}
		const text = (await readFile(file, { encoding: 'utf8', signal: abortSignal })).replace(byteOrderMark, '')
		if (text.includes('\0')) continue
		for await (const hit of hitsIn(file, text, match, abortSignal)) hits.push(hit)
	}
	return { hits, skipped }
}

async function* hitsIn(file: string, text: string, match: LineMatcher, abortSignal: AbortSignal): AsyncGenerator<SearchHit> {
	const lines = text.split(lineBreak)
	// What comes after the last line break is only a line when there's something in it.
	if (lines.at(-1) === '') lines.pop()
	for (const [index, line] of lines.entries()) {
		if (index % linesPerTurn === linesPerTurn - 1) await setImmediate(undefined, { signal: abortSignal })
		const at = match(line)
		if (at === undefined) continue
		// Only parsed once something in the file matches.
		const heading = markdownFile.test(file) ? mountedHeadings(file, text)(index + 1) : undefined
		yield {
			path: file,
			line: index + 1,
			text: cutAround(line, at),
			before: lines.slice(Math.max(0, index - contextLines), index).map((each) => cutAround(each, 0)),
			after: lines.slice(index + 1, index + 1 + contextLines).map((each) => cutAround(each, 0)),
			...(heading === undefined ? {} : { heading }),
		}
	}
}

/** `line`, or the part of a very long one around `at`. */
function cutAround(line: string, at: number): string {
	if (line.length <= maxLineLength) return line
	const start = Math.max(0, Math.min(at - Math.floor(maxLineLength / 2), line.length - maxLineLength))
	const end = start + maxLineLength
	return `${start === 0 ? '' : '…'}${line.slice(start, end).toWellFormed()}${end === line.length ? '' : '…'}`
}
