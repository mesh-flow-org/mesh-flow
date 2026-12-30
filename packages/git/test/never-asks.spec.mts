import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { neverAnsweringProgram, refusingRemote } from '@mesh-flow/test-support/local-remote'
import { describe, expect, onTestFinished, vi } from 'vitest'
import { basicAuthHeaderEnvironment } from '../src/auth.mts'
import { gitClient } from '../src/client.mts'
import { runGit } from '../src/run-git.mts'

/** How long a refused fetch may take to fail: a few processes in a row take seconds on a slow runner. */
const failsWithin = duration.of('15s')

describe('git never asks for a login', () => {
	test.for([
		['GIT_ASKPASS', 'as an editor terminal does'],
		['SSH_ASKPASS', 'as a desktop session does'],
	] as const)('fails at once with %s set to a program that never answers, %s', async ([variable], { abortSignal }) => {
		// Arrange
		stubEnvironment(variable, await neverAnsweringProgram())
		const { fetch } = await refusedFetch(abortSignal)

		// Act
		const fetching = fetch.run()

		// Assert
		const result = await settlesWithin(fetching, failsWithin)
		expect(result.ok).toBe(false)
		expect(result.stderr).toMatch(/could not read Username/i)
	})

	test("fails at once when the user's core.askPass never answers", async ({ abortSignal }) => {
		// Arrange
		await stubGlobalConfig(`[core]\n\taskPass = ${JSON.stringify(await neverAnsweringProgram())}\n`)
		const { fetch } = await refusedFetch(abortSignal)

		// Act
		const fetching = fetch.run()

		// Assert
		const result = await settlesWithin(fetching, failsWithin)
		expect(result.ok).toBe(false)
		expect(result.stderr).toMatch(/could not read Username/i)
	})

	test("fails at once when a fetch has no credential and the user's credential helper never answers", async ({ abortSignal }) => {
		// Arrange
		await stubGlobalConfig(`[credential]\n\thelper = ${JSON.stringify(`!${await neverAnsweringProgram()}`)}\n`)
		const { fetch } = await refusedFetch(abortSignal, { withCredential: false })

		// Act
		const fetching = fetch.run()

		// Assert
		const result = await settlesWithin(fetching, failsWithin)
		expect(result.ok).toBe(false)
		expect(result.stderr).toMatch(/could not read Username/i)
	})

	test("runs git without the askpass variables and with git's messages in English", async ({ abortSignal }) => {
		// Arrange
		stubEnvironment('GIT_ASKPASS', await neverAnsweringProgram())
		stubEnvironment('LANGUAGE', 'de')

		// Act
		const printed = await runGit(['-c', 'alias.print-environment=!env', 'print-environment'], {
			workingDirectory: await temporaryDirectory(),
			abortSignal,
		})

		// Assert
		const variables = printed.stdout.split('\n')
		expect(variables).toContain('LANGUAGE=en')
		expect(variables).toContain('GIT_TERMINAL_PROMPT=0')
		expect(variables.some((variable) => variable.startsWith('GIT_ASKPASS='))).toBe(false)
	})
})

/** Sets an environment variable for this test only. */
function stubEnvironment(name: string, value: string): void {
	vi.stubEnv(name, value)
	onTestFinished(() => {
		vi.unstubAllEnvs()
	})
}

/** Makes `content` the user's global git config for this test only. */
async function stubGlobalConfig(content: string): Promise<void> {
	const file = path.join(await temporaryDirectory(), 'gitconfig')
	await writeFile(file, content)
	stubEnvironment('GIT_CONFIG_GLOBAL', file)
}

/**
 * A fetch from a remote that refuses every login, not run yet: wrapped, since awaiting a command
 * runs it. With a credential by default, as a connector has, whose own environment already turns
 * credential helpers off.
 */
async function refusedFetch(abortSignal: AbortSignal, { withCredential = true } = {}) {
	const remote = await refusingRemote()
	const git = gitClient({
		workingDirectory: await temporaryDirectory(),
		...(withCredential ? { environment: basicAuthHeaderEnvironment('x-access-token', 'ghp_test') } : {}),
		abortSignal,
	})
	await git.init({ bare: true, quiet: true })
	return { fetch: git.fetch(`${remote}/team/app.git`, ['main']) }
}
