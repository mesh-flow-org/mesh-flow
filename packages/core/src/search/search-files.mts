import { readdir } from 'node:fs/promises'
import path from 'node:path'
import type { IndexedHeading } from '@mesh-flow/protocol'
import { toPosix } from '../run/to-posix.mts'
import { cutLine } from './cut-line.mts'
import type { FileFilter } from './file-filter.mts'
import { headingsByLine } from './headings-by-line.mts'
import type { LineMatcher } from './line-matcher.mts'
import { readLines, type Unsearchable } from './line-reader.mts'
import { takingTurns } from './turns.mts'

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

/** What reading files for a search gives. */
export interface SearchedFiles {
	/** The first {@link maxKeptHits} lines that match. */
	readonly hits: readonly SearchHit[]
	/** How many lines match. */
	readonly total: number
	/** The files with a line too long to search. */
	readonly skipped: readonly string[]
}

/**
 * The files in `folder` and its subfolders whose path in it `wanted` takes, absolute and sorted.
 * Links aren't followed, so nothing outside the folder is found. Subfolders named in `skipped`
 * aren't walked.
 */
export async function filesIn(
	folder: string,
	wanted: FileFilter,
	abortSignal: AbortSignal,
	skipped: ReadonlySet<string> = new Set(),
): Promise<readonly string[]> {
	const files: string[] = []
	// Walked here, because `readdir`'s own `recursive` goes into links to folders.
	const folders = [folder]
	for (let current = folders.pop(); current !== undefined; current = folders.pop()) {
		abortSignal.throwIfAborted()
		for (const entry of await readdir(current, { withFileTypes: true })) {
			const found = path.join(current, entry.name)
			if (entry.isDirectory() && !skipped.has(entry.name)) folders.push(found)
			else if (entry.isFile() && wanted(toPosix(path.relative(folder, found)))) files.push(found)
		}
	}
	return files.toSorted()
}

/** What to find in which files. */
export interface LineSearch {
	readonly files: readonly string[]
	readonly match: LineMatcher
	/** A Markdown file's headings, in the order of their lines. None for another file. */
	readonly headingsOf: (file: string) => readonly IndexedHeading[]
}

/**
 * The most matching lines that are kept. Any more are only counted, so a query that matches all of a
 * large file doesn't fill the memory. Far more than an agent reads.
 */
export const maxKeptHits = 10_000

/** The lines that match, in the order of the files. Binary files hold none. */
export async function searchFiles({ files, match, headingsOf }: LineSearch, abortSignal: AbortSignal): Promise<SearchedFiles> {
	const hits: SearchHit[] = []
	const skipped: string[] = []
	let total = 0
	for (const file of files) {
		const search: SearchInFile = { match, headingAt: headingsByLine(headingsOf(file)), hitsToKeep: maxKeptHits - hits.length }
		const found = await hitsIn(file, search, abortSignal)
		if (found === 'line too long') skipped.push(file)
		if (typeof found === 'string') continue
		hits.push(...found.hits)
		total += found.total
	}
	return { hits, total, skipped }
}

/** What one file gives. */
interface FileHits {
	readonly hits: readonly SearchHit[]
	readonly total: number
}

/** What to look for in one file. */
interface SearchInFile {
	readonly match: LineMatcher
	readonly headingAt: (line: number) => string | undefined
	/** How many hits to keep. The rest are counted. */
	readonly hitsToKeep: number
}

async function hitsIn(
	file: string,
	{ match, headingAt, hitsToKeep }: SearchInFile,
	abortSignal: AbortSignal,
): Promise<FileHits | Unsearchable> {
	const hits: SearchHit[] = []
	const nextTurn = takingTurns(abortSignal)
	let total = 0
	let lineNumber = 0
	let previous: string | undefined
	/** The hit on the previous line, waiting for this one to come after it. */
	let pendingHit: SearchHit | undefined
	for await (const lines of readLines(file, abortSignal)) {
		if (typeof lines === 'string') return lines
		for (const line of lines) {
			await nextTurn()
			lineNumber += 1
			if (pendingHit !== undefined) hits.push({ ...pendingHit, after: [cutLine(line)] })
			pendingHit = undefined
			const at = match(line)
			if (at !== undefined) total += 1
			if (at !== undefined && total <= hitsToKeep) {
				const heading = headingAt(lineNumber)
				pendingHit = {
					path: file,
					line: lineNumber,
					text: cutLine(line, at),
					before: previous === undefined ? [] : [cutLine(previous)],
					after: [],
					...(heading === undefined ? {} : { heading }),
				}
			}
			previous = line
		}
	}
	if (pendingHit !== undefined) hits.push(pendingHit)
	return { hits, total }
}
