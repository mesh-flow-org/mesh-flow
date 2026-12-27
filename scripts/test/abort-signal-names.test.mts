// @vitest-environment node
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, onTestFinished, test } from 'vitest'

const repositoryRoot = path.resolve(import.meta.dirname, '../..')
const configFile = path.join(repositoryRoot, '.oxlintrc.json')
/** oxlint's own launcher, a Node.js script, run with this Node.js: `node_modules/.bin` holds shell and cmd shims instead. */
const oxlint = path.join(repositoryRoot, 'node_modules/oxlint/bin/oxlint')

/** Runs `program` and gives what it wrote to stdout, whatever it exits with: oxlint exits with 1 when it reports. */
function outputOf(program: string, programArguments: readonly string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn(program, programArguments, { stdio: ['ignore', 'pipe', 'inherit'] })
		let output = ''
		child.stdout.setEncoding('utf8')
		child.stdout.on('data', (chunk: string) => {
			output += chunk
		})
		child.once('error', reject)
		child.once('close', () => {
			resolve(output)
		})
	})
}

/** Lints `source` with the repository's config, as a file of its own, and gives the rules it broke. */
async function brokenRules(source: string, fileName = 'example.mts'): Promise<string[]> {
	const directory = await mkdtemp(path.join(tmpdir(), 'abort-signal-names-'))
	onTestFinished(() => rm(directory, { recursive: true, force: true }))
	const file = path.join(directory, fileName)
	await writeFile(file, source)
	const output = await outputOf(process.execPath, [oxlint, '--config', configFile, '--format', 'unix', file])
	return [...output.matchAll(/\[Error\/([\w-]+\([\w-]+\))\]/g)].map((match) => match[1] ?? '')
}

describe('abortSignal names', () => {
	test('reports a variable or parameter named signal', async () => {
		// Act
		const rules = await brokenRules('export const wait = (signal: AbortSignal) => signal.aborted\n')

		// Assert
		expect(rules).toContain('unicorn-js(name-replacements)')
	})

	test('reports a member named signal in a type of ours', async () => {
		// Act
		const rules = await brokenRules('export interface Options {\n\treadonly signal: AbortSignal\n}\n')

		// Assert
		expect(rules).toEqual(['mesh-flow(abort-signal-member)'])
	})

	test('reports a member named signal in a class of ours', async () => {
		// Act
		const rules = await brokenRules('export class Waiter {\n\treadonly signal = new AbortController().signal\n}\n')

		// Assert
		expect(rules).toEqual(['mesh-flow(abort-signal-member)'])
	})

	test("passes abortSignal on to a platform API's own signal option", async () => {
		// Act
		const rules = await brokenRules(
			"export const read = (abortSignal: AbortSignal) => fetch('https://example.com', { signal: abortSignal })\n",
		)

		// Assert
		expect(rules).toEqual([])
	})

	test('passes longer names with abortSignal or processSignal in them', async () => {
		// Act
		const rules = await brokenRules(
			[
				'export const runAbortSignal = new AbortController().signal',
				'export const stop = (processSignal: NodeJS.Signals) => processSignal',
				'',
			].join('\n'),
			'run-abort-signal.mts',
		)

		// Assert
		expect(rules).toEqual([])
	})
})
