import { chmod, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished, vi } from 'vitest'
import { basicAuthHeaderEnvironment } from '../src/auth.mts'
import { gitClient } from '../src/client.mts'

/** How long a refused fetch may take to fail: a few processes in a row take seconds on a slow runner. */
const failsWithin = duration.of('15s')

describe('git never asks for a login', () => {
	test.each([
		['GIT_ASKPASS', 'an editor terminal sets'],
		['SSH_ASKPASS', 'a desktop session sets'],
	])('fails a refused fetch at once with %s, which %s, pointing at a program that never answers', async (variable) => {
		// Arrange
		stubEnvironment(variable, await neverAnsweringProgram())
		const git = await refusedClient()

		// Act
		const fetching = git.fetch.run()

		// Assert
		const result = await settlesWithin(fetching, failsWithin)
		expect(result.ok).toBe(false)
		expect(result.stderr).toMatch(/could not read Username/i)
	})

	test("fails a refused fetch at once with the user's core.askPass pointing at a program that never answers", async () => {
		// Arrange
		const directory = await temporaryDirectory()
		const globalConfig = path.join(directory, 'gitconfig')
		await writeFile(globalConfig, `[core]\n\taskPass = ${JSON.stringify(await neverAnsweringProgram())}\n`)
		stubEnvironment('GIT_CONFIG_GLOBAL', globalConfig)
		const git = await refusedClient()

		// Act
		const fetching = git.fetch.run()

		// Assert
		const result = await settlesWithin(fetching, failsWithin)
		expect(result.ok).toBe(false)
		expect(result.stderr).toMatch(/could not read Username/i)
	})

	test("fails a refused fetch without a credential at once with a credential helper in the user's config that never answers", async () => {
		// Arrange
		const directory = await temporaryDirectory()
		const globalConfig = path.join(directory, 'gitconfig')
		await writeFile(globalConfig, `[credential]\n\thelper = ${JSON.stringify(`!${await neverAnsweringProgram()}`)}\n`)
		stubEnvironment('GIT_CONFIG_GLOBAL', globalConfig)
		const git = await refusedClient({ withCredential: false })

		// Act
		const fetching = git.fetch.run()

		// Assert
		const result = await settlesWithin(fetching, failsWithin)
		expect(result.ok).toBe(false)
		expect(result.stderr).toMatch(/could not read Username/i)
	})
})

/** Sets an environment variable for this test only. */
function stubEnvironment(name: string, value: string): void {
	vi.stubEnv(name, value)
	onTestFinished(() => {
		vi.unstubAllEnvs()
	})
}

/**
 * A client for a server that refuses every login, and the fetch to try there. With a credential
 * by default, as a connector has, whose own environment already turns credential helpers off.
 */
async function refusedClient({ withCredential = true } = {}) {
	const server = await refusingServer()
	const git = gitClient({
		workingDirectory: await temporaryDirectory(),
		...(withCredential ? { environment: basicAuthHeaderEnvironment('x-access-token', 'ghp_test') } : {}),
		abortSignal: new AbortController().signal,
	})
	await git.init({ bare: true, quiet: true })
	return { fetch: git.fetch(`${server}/team/app.git`, ['main']) }
}

/** A script that never answers and never ends on its own, as an askpass or a credential helper. */
async function neverAnsweringProgram(): Promise<string> {
	const file = path.join(await temporaryDirectory(), 'never-answers.sh')
	await writeFile(file, '#!/bin/sh\nsleep 60\n')
	await chmod(file, 0o755)
	return file
}

/** An HTTP server that answers every request with a 401 that asks for Basic credentials. */
async function refusingServer(): Promise<string> {
	const server: Server = createServer((_request, response) => {
		response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' }).end()
	})
	await new Promise<void>((resolve) => {
		server.listen(0, '127.0.0.1', resolve)
	})
	onTestFinished(
		() =>
			new Promise<void>((resolve) => {
				server.close(() => {
					resolve()
				})
				server.closeAllConnections()
			}),
	)
	const address = server.address()
	if (address === null || typeof address === 'string') throw new Error('No port.')
	return `http://127.0.0.1:${String(address.port)}`
}
