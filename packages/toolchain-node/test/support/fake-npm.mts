import { chmod, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { vi } from 'vitest'
import { z } from 'zod'
import { temporaryDirectory } from './temporary-directory.mts'

/** How the fake answers one command, such as `ci`. */
export interface FakeAnswer {
	readonly stdout?: string
	readonly exitCode?: number
	/** Never exits, as an install whose lifecycle script waits for input. */
	readonly hang?: boolean
	/** Writes the value of this environment variable after `stdout`, to show what the command ran with. */
	readonly printVariable?: string
}

/** One logged call. */
const Arguments = z.array(z.string())

const script = fileURLToPath(new URL('fake-npm-cli.mts', import.meta.url))

/**
 * Puts a fake `npm` first on the `PATH` for the test, answering each command as `answers` says,
 * and resolves to a reader of the calls it got.
 */
export async function fakeNpm(answers: Readonly<Record<string, FakeAnswer>> = {}) {
	const bin = await temporaryDirectory()
	const log = path.join(bin, 'calls.log')
	const answersFile = path.join(bin, 'answers.json')
	await writeFile(log, '')
	await writeFile(answersFile, JSON.stringify(answers))
	await writeFile(path.join(bin, 'npm'), `#!/bin/sh\nexec node "${script}" "$@"\n`)
	await chmod(path.join(bin, 'npm'), 0o755)
	await writeFile(path.join(bin, 'npm.cmd'), `@node "${script}" %*\r\n`)
	vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH ?? ''}`)
	vi.stubEnv('FAKE_NPM_LOG', log)
	vi.stubEnv('FAKE_NPM_ANSWERS', answersFile)
	return {
		/** The arguments of every call, in order. */
		async calls(): Promise<string[][]> {
			const lines = (await readFile(log, 'utf8')).split('\n').filter(Boolean)
			return lines.map((line) => Arguments.parse(JSON.parse(line)))
		},
	}
}

/** Leaves only an empty directory on the `PATH`, so no `npm` runs. */
export async function noNpm(): Promise<void> {
	vi.stubEnv('PATH', await temporaryDirectory())
}
