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
/** How long one oxlint run may take before the test gives up on it. Milliseconds, for `AbortSignal.timeout`: the root has no `@mesh-flow/duration`. */
const oxlintTimeoutMs = 30_000
/** How long one test may take: above `oxlintTimeoutMs`, so a hung oxlint is killed and reported rather than left running. Milliseconds, for vitest. */
const testTimeoutMs = 45_000
/** oxlint's exit codes for "nothing to report" and "reported something". Anything else means it didn't lint. */
const lintedExitCodes = new Set([0, 1])
/** A report in oxlint's unix format ends with the rule, as `[Error/plugin(rule)]`. */
const reportedRule = /\[Error\/([\w-]+\([\w-]+\))\]/g
const abortSignalRule = 'mesh-flow(abort-signal-name)'

/** Runs `program` and gives what it wrote to stdout. Rejects when it exits with a code oxlint doesn't lint with, or takes too long. */
function outputOf(program: string, programArguments: readonly string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn(program, programArguments, {
			stdio: ['ignore', 'pipe', 'pipe'],
			signal: AbortSignal.timeout(oxlintTimeoutMs),
		})
		let output = ''
		let errorOutput = ''
		child.stdout.setEncoding('utf8')
		child.stderr.setEncoding('utf8')
		child.stdout.on('data', (chunk: string) => {
			output += chunk
		})
		child.stderr.on('data', (chunk: string) => {
			errorOutput += chunk
		})
		child.once('error', reject)
		child.once('close', (exitCode) => {
			if (exitCode !== null && lintedExitCodes.has(exitCode)) resolve(output)
			else reject(new Error(`oxlint exited with ${String(exitCode)}: ${errorOutput}${output}`))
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
	return [...output.matchAll(reportedRule)].map((match) => match[1] ?? '')
}

describe('abortSignal names', { timeout: testTimeoutMs }, () => {
	test('reports a parameter named signal', async () => {
		// Arrange
		const source = 'export const wait = (signal: AbortSignal) => signal.aborted\n'

		// Act
		const rules = await brokenRules(source)

		// Assert
		expect(rules).toEqual([abortSignalRule])
	})

	test('reports signal as a part of a longer name', async () => {
		// Arrange
		const source = 'export const waitSignal = new AbortController().signal\n'

		// Act
		const rules = await brokenRules(source)

		// Assert
		expect(rules).toEqual([abortSignalRule])
	})

	test('reports signal destructured under its own name', async () => {
		// Arrange
		const source =
			'export const aborted = ({ signal }: { readonly abortSignal: AbortSignal; readonly signal: AbortSignal }) => signal.aborted\n'

		// Act
		const rules = await brokenRules(source)

		// Assert
		expect(rules).toEqual([abortSignalRule, abortSignalRule])
	})

	test('reports a member named signal in a type of ours', async () => {
		// Arrange
		const source = 'export interface Options {\n\treadonly signal: AbortSignal\n}\n'

		// Act
		const rules = await brokenRules(source)

		// Assert
		expect(rules).toEqual([abortSignalRule])
	})

	test('reports a private member and a method of a class of ours', async () => {
		// Arrange
		const source = [
			'export class Waiter {',
			'\treadonly #closeSignal = new AbortController().signal',
			'\tcleanupSignal(): AbortSignal {',
			'\t\treturn this.#closeSignal',
			'\t}',
			'}',
			'',
		].join('\n')

		// Act
		const rules = await brokenRules(source)

		// Assert
		expect(rules).toEqual([abortSignalRule, abortSignalRule])
	})

	test('reports a file named after a signal', async () => {
		// Arrange
		const source = 'export const nothing = undefined\n'

		// Act
		const rules = await brokenRules(source, 'timeout-signal.mts')

		// Assert
		expect(rules).toEqual([abortSignalRule])
	})

	test('reports names of ours that import, catch, type parameters and enums declare', async () => {
		// Arrange
		const source = [
			"import { readFile as readSignal } from 'node:fs/promises'",
			'export type Wrapped<TimeoutSignal> = { readonly value: TimeoutSignal }',
			'export enum Stop { closeSignal }',
			'export const read = async () => {',
			'\ttry {',
			"\t\treturn await readSignal('x')",
			'\t} catch (stopSignal) {',
			'\t\treturn stopSignal',
			'\t}',
			'}',
			'',
		].join('\n')

		// Act
		const rules = await brokenRules(source)

		// Assert
		expect(rules).toEqual([abortSignalRule, abortSignalRule, abortSignalRule, abortSignalRule])
	})

	test('reports methods of an object literal, overloads, abstract methods and constructor types', async () => {
		// Arrange
		const source = [
			'export const waiter = {',
			'\tcleanupSignal: () => undefined,',
			'\tcloseSignal() {',
			'\t\treturn undefined',
			'\t},',
			"\t'quoteSignal'() {",
			'\t\treturn undefined',
			'\t},',
			'}',
			'export abstract class Backend {',
			'\tabstract close(signal: AbortSignal): void',
			'\topen(signal: AbortSignal): void',
			'\topen(abortSignal: AbortSignal): void {',
			'\t\tvoid abortSignal',
			'\t}',
			'}',
			'export type Make = new (signal: AbortSignal) => Backend',
			'',
		].join('\n')

		// Act
		const rules = await brokenRules(source)

		// Assert
		expect(rules).toEqual([abortSignalRule, abortSignalRule, abortSignalRule, abortSignalRule, abortSignalRule])
	})

	test('reports signal before a digit and in a dotted file name', async () => {
		// Arrange
		const source = 'export const signal2 = new AbortController().signal\n'

		// Act
		const rules = await brokenRules(source, 'run.signal.test.mts')

		// Assert
		expect(rules).toEqual([abortSignalRule, abortSignalRule])
	})

	test('reports an assignment to a destructured name only where the name is declared', async () => {
		// Arrange
		const source = [
			'let waitSignal = 0',
			';[waitSignal] = [1]',
			';({ value: waitSignal } = { value: 2 })',
			'export { waitSignal }',
			'',
		].join('\n')

		// Act
		const rules = await brokenRules(source)

		// Assert
		expect(rules).toEqual([abortSignalRule])
	})

	test("passes abortSignal on to a platform API's own signal option", async () => {
		// Arrange
		const source = [
			"export const read = (abortSignal: AbortSignal) => fetch('https://example.com', { signal: abortSignal })",
			'export const aborted = ({ signal: abortSignal }: Request) => abortSignal.aborted',
			'',
		].join('\n')

		// Act
		const rules = await brokenRules(source)

		// Assert
		expect(rules).toEqual([])
	})

	test('passes longer names with abortSignal or processSignal in them', async () => {
		// Arrange
		const source = [
			'export const runAbortSignal = new AbortController().signal',
			'export const stop = (processSignal: NodeJS.Signals) => processSignal',
			'',
		].join('\n')

		// Act
		const rules = await brokenRules(source, 'run-abort-signal.mts')

		// Assert
		expect(rules).toEqual([])
	})

	test('leaves abbreviations next to abortSignal to unicorn', async () => {
		// Arrange
		const source = 'export const abortSignalArgs = [new AbortController().signal]\n'

		// Act
		const rules = await brokenRules(source)

		// Assert
		expect(rules).toEqual(['unicorn-js(name-replacements)'])
	})
})
