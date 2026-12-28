import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { maxSearchedLineLength, readLines, type LineBatch } from '../src/search/line-reader.mts'

/** How much Node batches of a file at a time. */
const pieceLength = 64 * 1024

describe('readLines', () => {
	test.for([
		['every kind of line break', 'one\ntwo\r\nthree\rfour', ['one', 'two', 'three', 'four']],
		['empty lines', '\n\na\n', ['', '', 'a']],
		['a line break at the end', 'one\r\n', ['one']],
		['a carriage return at the end', 'one\r', ['one']],
		['a byte order mark', '\uFEFFone', ['one']],
		['nothing', '', []],
	] as const)('gives the lines of a file with %s', async ([, text, expected], { abortSignal }) => {
		// Arrange
		const file = await fileOf(text)

		// Act
		const lines = await linesOf(file, abortSignal)

		// Assert
		expect(lines).toEqual(expected)
	})

	test('keeps what a piece cuts in two together', async ({ abortSignal }) => {
		// Arrange
		const beforeCut = 'a'.repeat(pieceLength - 1)
		const breakCut = await fileOf(`${beforeCut}\r\nnext`)
		const characterCut = await fileOf(`${beforeCut}€\nnext`)
		const lineCut = await fileOf(`${beforeCut}bcd\nnext`)

		// Act
		const lines = [await linesOf(breakCut, abortSignal), await linesOf(characterCut, abortSignal), await linesOf(lineCut, abortSignal)]

		// Assert
		expect(lines).toEqual([
			[beforeCut, 'next'],
			[`${beforeCut}€`, 'next'],
			[`${beforeCut}bcd`, 'next'],
		])
	})

	test('says a file is binary, also when that only shows later on', async ({ abortSignal }) => {
		// Arrange
		const file = await fileOf(`${'text\n'.repeat(pieceLength)}\0`)

		// Act
		const last = (await batchesOf(file, abortSignal)).at(-1)

		// Assert
		expect(last).toBe('binary')
	})

	test('stops at a line that is too long to hold', async ({ abortSignal }) => {
		// Arrange
		const file = await fileOf(Buffer.alloc(maxSearchedLineLength + 1, 'a'))

		// Act
		const read = await batchesOf(file, abortSignal)

		// Assert
		expect(read).toEqual(['line too long'])
	})
})

async function linesOf(file: string, abortSignal: AbortSignal): Promise<readonly string[]> {
	return (await batchesOf(file, abortSignal)).flat()
}

async function batchesOf(file: string, abortSignal: AbortSignal): Promise<readonly LineBatch[]> {
	const batches: LineBatch[] = []
	for await (const batch of readLines(file, abortSignal)) batches.push(batch)
	return batches
}

async function fileOf(content: string | Buffer): Promise<string> {
	const file = path.join(await temporaryDirectory(), 'file.txt')
	await writeFile(file, content)
	return file
}
