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
/**
 * How long one oxlint run may take before the test gives up on it. Milliseconds, for
 * `AbortSignal.timeout`: the root has no `@mesh-flow/duration`.
 */
const oxlintTimeoutMs = 30_000
/**
 * How long one test may take: above `oxlintTimeoutMs`, so a hung oxlint is killed and reported
 * rather than left running. Milliseconds, for vitest.
 */
const testTimeoutMs = 45_000
/** oxlint's exit codes for "nothing to report" and "reported something". Anything else means it didn't lint. */
const lintedExitCodes = new Set([0, 1])
/** A report in oxlint's unix format: `file:line:column: message [Error/plugin(rule)]`. */
const report = /^.+?:(\d+):\d+: .* \[Error\/([\w-]+\([\w-]+\))\]$/gm
const abortSignalRule = 'mesh-flow(abort-signal-name)'

/** What {@link brokenRules} gives for this rule's reports on `lines`. */
function abortSignalReports(...lines: number[]): string[] {
	return lines.map((line) => `${line} ${abortSignalRule}`)
}

/** Runs oxlint and gives what it wrote to stdout. Rejects when it exits with a code it doesn't lint with, or takes too long. */
function oxlintOutput(oxlintArguments: readonly string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [oxlint, ...oxlintArguments], {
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

/**
 * Lints `source` with the repository's config, as a file of its own, and gives the rules it broke
 * with their lines, as `3 plugin(rule)`.
 */
async function brokenRules(source: string, fileName = 'example.mts'): Promise<string[]> {
	const directory = await mkdtemp(path.join(tmpdir(), 'abort-signal-names-'))
	onTestFinished(() => rm(directory, { recursive: true, force: true }))
	const file = path.join(directory, fileName)
	await writeFile(file, source)
	const output = await oxlintOutput(['--config', configFile, '--format', 'unix', file])
	return [...output.matchAll(report)].map((match) => `${match[1] ?? ''} ${match[2] ?? ''}`)
}

describe('abortSignal names', { timeout: testTimeoutMs }, () => {
	test('reports a parameter named signal', async () => {
		// Arrange
		const source = 'export const wait = (signal: AbortSignal) => signal.aborted\n'

		// Act
		const rules = await brokenRules(source)

		// Assert
		expect(rules).toEqual(abortSignalReports(1))
	})

	test('reports signal as a part of a longer name', async () => {
		// Arrange
		const source = 'export const waitSignal = new AbortController().signal\n'

		// Act
		const rules = await brokenRules(source)

		// Assert
		expect(rules).toEqual(abortSignalReports(1))
	})

	test('reports signal destructured under its own name', async () => {
		// Arrange
		const source =
			'export const aborted = ({ signal }: { readonly abortSignal: AbortSignal; readonly signal: AbortSignal }) => signal.aborted\n'

		// Act
		const rules = await brokenRules(source)

		// Assert
		expect(rules).toEqual(abortSignalReports(1, 1))
	})

	test('reports a member named signal in a type of ours', async () => {
		// Arrange
		const source = 'export interface Options {\n\treadonly signal: AbortSignal\n}\n'

		// Act
		const rules = await brokenRules(source)

		// Assert
		expect(rules).toEqual(abortSignalReports(2))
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
		expect(rules).toEqual(abortSignalReports(2, 3))
	})

	test('reports a file named after a signal', async () => {
		// Arrange
		const source = 'export const nothing = undefined\n'

		// Act
		const rules = await brokenRules(source, 'timeout-signal.mts')

		// Assert
		expect(rules).toEqual(abortSignalReports(1))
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
		expect(rules).toEqual(abortSignalReports(1, 2, 3, 7))
	})

	test('reports overloads, abstract methods, constructor types and methods of an object literal, but not its plain keys', async () => {
		// Arrange
		const source = [
			'export const waiter = {',
			// A plain key may be another API's option, so it isn't reported.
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
		expect(rules).toEqual(abortSignalReports(3, 6, 11, 12, 17))
	})

	test('reports signal before a digit and in a dotted file name', async () => {
		// Arrange
		const source = 'export const signal2 = new AbortController().signal\n'

		// Act
		const rules = await brokenRules(source, 'run.signal.test.mts')

		// Assert
		expect(rules).toEqual(abortSignalReports(1, 1))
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
		expect(rules).toEqual(abortSignalReports(1))
	})

	test('reports names of ours in exports, index signatures, mapped types, tuples and quoted enum members', async () => {
		// Arrange
		const source = [
			'const abortSignal = new AbortController().signal',
			'export { abortSignal as closeSignal }',
			'export type Waits = { readonly [waitSignal: string]: number }',
			'export type Flags<Keys extends string> = { [keySignal in Keys]: boolean }',
			'export type Pair = [startSignal: AbortSignal, stop: AbortSignal]',
			"export enum Stop { 'quoteSignal' = 1 }",
			"export { abortSignal as 'stopSignal' }",
			'',
		].join('\n')

		// Act
		const rules = await brokenRules(source)

		// Assert
		expect(rules).toEqual(abortSignalReports(2, 3, 4, 5, 6, 7))
	})

	test("passes a package's own export imported as it is, and a loop over a name declared elsewhere", async () => {
		// Arrange
		const source = [
			"import { signal } from 'some-package'",
			'// oxlint-disable-next-line mesh-flow/abort-signal-name -- this test checks the loop, not the declaration',
			'let waitSignal = signal',
			'for ([waitSignal] of [[signal]]) void waitSignal',
			'export { signal, waitSignal }',
			'',
		].join('\n')

		// Act
		const rules = await brokenRules(source)

		// Assert
		expect(rules).toEqual([])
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
		expect(rules).toEqual(['1 unicorn-js(name-replacements)'])
	})
})
