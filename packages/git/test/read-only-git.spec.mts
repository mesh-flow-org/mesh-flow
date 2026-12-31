import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { ToolInputError } from '@mesh-flow/core'
import { duration } from '@mesh-flow/duration'
import { settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { readOnlyGit } from '../src/agent-tool/read-only-git.mts'
import { gitClient } from '../src/client.mts'

const identity = { 'user.name': 'Test', 'user.email': 'test@example.com' }

/** How long a stopped command may take to settle. */
const promptly = duration.of('3s')

/** A repository with one commit on `main`, and its folder. */
async function repository(abortSignal: AbortSignal) {
	const directory = await temporaryDirectory()
	const git = gitClient({ workingDirectory: directory, gitConfig: identity, abortSignal })
	await git.init({ branch: 'main', quiet: true })
	await writeFile(path.join(directory, 'README.md'), '# Example\n')
	await git.add()
	await git.commit({ message: 'Start', quiet: true })
	return { directory, git }
}

describe('readOnlyGit', () => {
	test('shows the status, the diff and the log of a repository', async ({ abortSignal }) => {
		// Arrange
		const { directory } = await repository(abortSignal)
		await writeFile(path.join(directory, 'README.md'), '# Example\nMore.\n')

		// Act
		const status = await readOnlyGit({ repository: directory, command: 'status', arguments: ['--short'] }, { abortSignal })
		const diff = await readOnlyGit({ repository: directory, command: 'diff' }, { abortSignal })
		const log = await readOnlyGit({ repository: directory, command: 'log', arguments: ['--format=%s'] }, { abortSignal })

		// Assert
		expect(status).toEqual({ exitCode: 0, output: ' M README.md', truncated: false })
		expect(diff.output).toContain('+More.')
		expect(log.output).toBe('Start')
	})

	test('hands a non-zero exit back as a result', async ({ abortSignal }) => {
		// Arrange
		const { directory } = await repository(abortSignal)

		// Act
		const shown = await readOnlyGit({ repository: directory, command: 'show', arguments: ['nowhere'] }, { abortSignal })

		// Assert
		expect(shown.exitCode).toBe(128)
		expect(shown.output).toContain('nowhere')
	})

	test("doesn't run a diff program the repository's config names", async ({ abortSignal }) => {
		// Arrange
		const { directory, git } = await repository(abortSignal)
		const marker = path.join(directory, 'ran.txt')
		await git.config('diff.external', `sh -c 'echo ran > ${marker}'`)
		await writeFile(path.join(directory, 'README.md'), '# Changed\n')

		// Act
		const diff = await readOnlyGit({ repository: directory, command: 'diff' }, { abortSignal })

		// Assert
		expect(diff.output).toContain('+# Changed')
		await expect(readFile(marker)).rejects.toThrow()
	})

	test('refuses options that write files or run programs, and a relative repository', async ({ abortSignal }) => {
		// Arrange
		const { directory } = await repository(abortSignal)

		// Act
		const writes = readOnlyGit({ repository: directory, command: 'diff', arguments: ['--output=leak.txt'] }, { abortSignal })
		const relative = readOnlyGit({ repository: 'checkout', command: 'status' }, { abortSignal })
		// @ts-expect-error -- an agent can send any command, and the schema refuses it
		const writing = readOnlyGit({ repository: directory, command: 'commit' }, { abortSignal })

		// Assert
		await expect(writes).rejects.toThrow(ToolInputError)
		await expect(relative).rejects.toThrow(ToolInputError)
		await expect(writing).rejects.toThrow(ToolInputError)
	})

	test('settles promptly when stopped, as every git call of the client does', async () => {
		// Arrange
		const controller = new AbortController()
		const { directory } = await repository(controller.signal)
		const running = readOnlyGit({ repository: directory, command: 'log' }, { abortSignal: controller.signal })

		// Act
		controller.abort(new Error('stop'))

		// Assert
		await expect(settlesWithin(running, promptly)).rejects.toThrow()
	})
})
