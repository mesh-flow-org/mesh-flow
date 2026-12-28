import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { toPosix } from '../run/to-posix.mts'
import type { IndexedHeading } from '@mesh-flow/protocol'
import { cutLine } from './cut-line.mts'
import type { FileFilter } from './file-filter.mts'
import type { LineMatcher } from './line-matcher.mts'
import { readLines } from './line-reader.mts'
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
	readonly hits: readonly SearchHit[]
	/** The files with a line too long to search. */
	readonly skipped: readonly string[]
}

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

/** What to find in which files. */
export interface FileSearch {
	readonly files: readonly string[]
	readonly match: LineMatcher
	/** A Markdown file's headings, in the order of their lines. None for another file. */
	readonly headingsOf: (file: string) => readonly IndexedHeading[]
}

/** The lines that match, in the order of the files. Binary files hold none. */
export async function searchFiles({ files, match, headingsOf }: FileSearch, abortSignal: AbortSignal): Promise<SearchedFiles> {
	const hits: SearchHit[] = []
	const skipped: string[] = []
	for (const file of files) {
		const found = await hitsIn(file, match, headingsOf(file), abortSignal)
		if (found === 'line too long') skipped.push(file)
		else if (found !== 'binary') for (const hit of found) hits.push(hit)
	}
	return { hits, skipped }
}

async function hitsIn(
	file: string,
	match: LineMatcher,
	headings: readonly IndexedHeading[],
	abortSignal: AbortSignal,
): Promise<readonly SearchHit[] | 'binary' | 'line too long'> {
	const hits: SearchHit[] = []
	const nextTurn = takingTurns(abortSignal)
	let number = 0
	let previous: string | undefined
	/** The hit on the previous line, which this line comes after. */
	let last: SearchHit | undefined
	/** How many headings are at or above this line. */
	let headingsAbove = 0
	for await (const lines of readLines(file, abortSignal)) {
		if (typeof lines === 'string') return lines
		for (const line of lines) {
			await nextTurn()
			number += 1
			if (last !== undefined) hits.push({ ...last, after: [cutLine(line)] })
			last = undefined
			const at = match(line)
			if (at !== undefined) {
				while ((headings[headingsAbove]?.line ?? Infinity) <= number) headingsAbove += 1
				const heading = headings[headingsAbove - 1]?.path
				last = {
					path: file,
					line: number,
					text: cutLine(line, at),
					before: previous === undefined ? [] : [cutLine(previous)],
					after: [],
					...(heading === undefined ? {} : { heading }),
				}
			}
			previous = line
		}
	}
	if (last !== undefined) hits.push(last)
	return hits
}
