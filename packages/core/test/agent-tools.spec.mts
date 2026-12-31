import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Message } from '@earendil-works/pi-ai'
import { duration } from '@mesh-flow/duration'
import { settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { asInRequest, callsTool, says, scriptedModel, textOf } from '@mesh-flow/test-support/scripted-model'
import { describe, expect } from 'vitest'
import { agent } from '../src/agent/agent.mts'
import { renderValue } from '../src/render/to-prompt.mts'
import { workspaceSearch } from '../src/search/workspace-search.mts'
import { shell, type ShellResult } from '../src/shell/shell.mts'
import { runBody } from './support/run-body.mts'

/** How long a stopped run may take to settle: the body's and the store's grace, with a margin. */
const promptly = duration.of('3s')

/** The names of the tools the model was offered in a request: its system messages add them. */
function toolNames(request: { readonly messages: readonly Message[] } | undefined): string[] {
	return (request?.messages ?? [])
		.flatMap((message) => (message.role === 'system' ? (message.toolsAdded ?? []) : []))
		.map((offered) => offered.name)
		.toSorted()
}

describe("an agent's tools", () => {
	test('are the file tools and searchFolder, without a shell', async () => {
		// Arrange
		const model = scriptedModel([says('done')])
		const helper = agent({ model: model.id })

		// Act
		const run = await runBody(() => helper.loop`Look around.`, model)
		await run.result

		// Assert
		expect(toolNames(model.requests[0])).toEqual(['edit', 'read', 'searchFolder', 'write'])
	})

	test('include bash when the template names shell', async () => {
		// Arrange
		const model = scriptedModel([callsTool('bash', { command: 'echo hello > greeting.txt; exit 3' }), says('done')])
		const helper = agent({ model: model.id })

		// Act
		const run = await runBody(() => helper.loop`Run what you need with ${shell}.`, model)
		await run.result

		// Assert
		expect(toolNames(model.requests[0])).toEqual(['bash', 'edit', 'read', 'searchFolder', 'write'])
		expect(textOf(model.requests[0])).toContain('Run what you need with `bash`.')
		// It ran in the workspace, and the exit code went back to the agent instead of failing the loop.
		expect(await readFile(path.join(run.workspace, 'greeting.txt'), 'utf8')).toBe('hello\n')
		expect(textOf(model.requests[1])).toContain('Exit code 3.')
	})

	test("hand a searchFolder of a folder that isn't there back to the agent", async () => {
		// Arrange
		const model = scriptedModel([callsTool('searchFolder', { folder: 'missing', files: '*.md' }), says('done')])
		const helper = agent({ model: model.id })

		// Act
		const run = await runBody(() => helper.loop`Find the docs.`, model)

		// Assert
		expect(await run.result).toBe('done')
		expect(textOf(model.requests[1])).toContain(asInRequest(`${path.join(run.workspace, 'missing')} isn't a folder.`))
	})
})

describe('searchFolder', () => {
	test('finds files and lines in a folder, leaving out .git and node_modules', async ({ abortSignal }) => {
		// Arrange
		const workspace = await temporaryDirectory()
		await writeFiles(workspace, {
			'app/docs/architecture.md': '# Architecture\nOne service.\n',
			'app/docs/stack.md': '# Stack\nTypeScript.\n',
			'app/node_modules/package/readme.md': '# Package\n',
			'app/.git/description.md': '# Git\n',
		})
		const documentation = path.join(workspace, 'app', 'docs')

		// Act
		const run = await runBody(
			async () => ({
				files: await workspaceSearch({ folder: 'app', files: '*.md' }, { abortSignal }),
				lines: await workspaceSearch({ folder: path.join(workspace, 'app'), query: 'typescript' }, { abortSignal }),
			}),
			{ workspace },
		)

		// Assert
		expect(await run.result).toMatchObject({
			files: { total: 2, files: [path.join(documentation, 'architecture.md'), path.join(documentation, 'stack.md')] },
			lines: { total: 1, hits: [{ path: path.join(documentation, 'stack.md'), line: 2, text: 'TypeScript.' }] },
		})
	})

	test("says so when the folder isn't there", async ({ abortSignal }) => {
		// Arrange
		const workspace = await temporaryDirectory()

		// Act
		const run = await runBody(() => workspaceSearch({ folder: 'missing', files: '*' }, { abortSignal }), { workspace })

		// Assert
		expect(await run.result).toBe(`${path.join(workspace, 'missing')} isn't a folder.`)
	})
})

describe('shell', () => {
	test('runs a command in the workspace and gives its exit code and output', async ({ abortSignal }) => {
		// Arrange
		const workspace = await temporaryDirectory()

		// Act
		const run = await runBody(() => shell({ command: 'echo here > ran.txt; echo done; echo oops >&2; exit 2' }, { abortSignal }), {
			workspace,
		})

		// Assert
		const result = await run.result
		expect(result).toMatchObject({ exitCode: 2, truncated: false })
		expect(await renderValue(result)).toBe('Exit code 2.\ndone\noops\n')
		expect(await readFile(path.join(workspace, 'ran.txt'), 'utf8')).toBe('here\n')
	})

	test('with commands, runs an allowed command and hands a refused one back to the agent', async () => {
		// Arrange
		const gitReads = shell.with({ commands: ['echo', 'git status'] })
		const model = scriptedModel([
			callsTool('bash', { command: 'echo hi; touch chained.txt' }),
			callsTool('bash', { command: 'git statusx' }),
			callsTool('bash', { command: 'echo allowed' }),
			says('done'),
		])
		const helper = agent({ model: model.id })

		// Act
		const run = await runBody(() => helper.loop`Use ${gitReads}.`, model)

		// Assert
		expect(await run.result).toBe('done')
		expect(textOf(model.requests[1])).toContain('Only echo, git status, each with its arguments')
		expect(textOf(model.requests[2])).toContain('Only echo, git status, each with its arguments')
		expect(textOf(model.requests[3])).toContain('Exit code 0.\\nallowed')
		await expect(readFile(path.join(run.workspace, 'chained.txt'))).rejects.toThrow()
	})

	test('with a timeout, stops a command that runs too long and says so', async ({ abortSignal }) => {
		// Arrange
		const quick = shell.with({ timeout: duration.of('200ms') })

		// Act
		const run = await runBody(() => quick({ command: 'echo started; sleep 100' }, { abortSignal }))

		// Assert
		const result = await settlesWithin(run.result, promptly)
		expect(result).toMatchObject({ exitCode: undefined, timedOut: true })
		expect(await renderValue(result)).toBe('Stopped after 200ms, before it exited.\nstarted\n')
	})

	test('gives the end of a long output, and keeps all of it in the workspace', async ({ abortSignal }) => {
		// Arrange
		const workspace = await temporaryDirectory()

		// Act
		let result: ShellResult | undefined
		const run = await runBody(
			async () => {
				result = await shell({ command: 'seq 1 5000' }, { abortSignal })
			},
			{ workspace },
		)
		await run.result

		// Assert
		expect(result).toMatchObject({ truncated: true })
		expect(result?.output.split('\n').at(-2)).toBe('5000')
		expect(result?.output).not.toContain('\n1000\n')
		const fullOutput = result?.fullOutput ?? ''
		expect(path.dirname(fullOutput)).toBe(path.join(workspace, 'shell'))
		expect((await readFile(fullOutput, 'utf8')).split('\n')).toHaveLength(5001)
	})

	test('settles promptly when the run is stopped while a command never exits', async () => {
		// Arrange
		const run = await runBody(() => shell({ command: 'sleep 1000' }))
		await expect.poll(() => run.channel.events.some((event) => event.type === 'tool-call')).toBe(true)

		// Act
		run.controller.abort(new Error('stop'))
		const outcome = await settlesWithin(run.outcome, promptly)

		// Assert
		expect(outcome.status).toBe('failed')
	})
})

async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
	for (const [relative, text] of Object.entries(files)) {
		const file = path.join(root, relative)
		await mkdir(path.dirname(file), { recursive: true })
		await writeFile(file, text)
	}
}
