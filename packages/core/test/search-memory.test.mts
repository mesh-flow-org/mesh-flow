import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { duration } from '@mesh-flow/duration'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { expect } from 'vitest'

const run = promisify(execFile)

const searchModule = pathToFileURL(path.join(import.meta.dirname, '../src/search/search-files.mts')).href

test(
	'searches a file larger than the memory there is, with hits all over it',
	async ({ abortSignal }) => {
		// Arrange
		const heapMb = 64
		const fileMb = heapMb * 3
		const linesPerMb = 65_536
		const linesPerHit = 2000
		const file = path.join(await temporaryDirectory(), 'large.log')
		const megabyte = 'sixteen letters\n'.repeat(linesPerMb)
		await writeFile(file, megabyte.repeat(fileMb))
		const script = `
		import { searchFiles } from ${JSON.stringify(searchModule)}
		let line = 0
		const match = () => (line++ % ${linesPerHit} === 0 ? 0 : undefined)
		const search = { files: [${JSON.stringify(file)}], match, headingsOf: () => [] }
		const { total } = await searchFiles(search, new AbortController().signal)
		console.log(total)
	`

		// Act
		const { stdout } = await run(
			process.execPath,
			['--conditions=source', `--max-old-space-size=${heapMb}`, '--input-type=module', '--eval', script],
			{ signal: abortSignal },
		)

		// Assert
		expect(Number(stdout)).toBe(Math.ceil((fileMb * linesPerMb) / linesPerHit))
	},
	duration.of('1m').to('ms'),
)
