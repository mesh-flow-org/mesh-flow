import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { hostTool } from '@mesh-flow/gateway'
import { describe, expect, onTestFinished, test, vi } from 'vitest'
import { z } from 'zod'
import { main } from '../src/cli/main.mts'
import { withPackedApp } from '../src/cli/with-packed-app.mts'
import type { LoadedConnector } from '../src/connectors/load-connectors.mts'
import { controlClient, type ControlClient } from '../src/control/control-client.mts'
import { serveEngine } from '../src/serve/serve-engine.mts'
import { hostBackend, hostSandboxLayout } from './support/host-backend.mts'
import { temporaryDirectory } from '@mesh-flow/test-support'
import { builtApp, deployThroughApi, runtimeScript, userRun } from './support/test-app.mts'

const abortSignal = new AbortController().signal

async function serve(connectors: readonly LoadedConnector[] = []) {
	const home = await temporaryDirectory()
	const served = await serveEngine({
		keychain: false,
		connectors: () => Promise.resolve(connectors),
		home,
		backend: hostBackend(path.join(home, 'sandboxes')),
		layout: hostSandboxLayout,
		abortSignal,
	})
	onTestFinished(() => served.close({ pause: duration.of('5s').toAbortSignal(), backend: duration.of('10s').toAbortSignal() }))
	const client = controlClient(served.socketPath)
	return { client, home, served }
}

const ask = runtimeScript(`
mailbox.send({ type: 'request', request: { kind: 'input', id: 'story', question: 'Which story?', fields: {} } })
const { value } = await mailbox.answer('story', abortSignal)
event('answered', 'input-answered', { value })
mailbox.send({ type: 'succeeded' })
`)

describe.skipIf(process.platform !== 'linux')('the control API', () => {
	test('starts a run, answers its request and shows its events', async () => {
		// Arrange
		const { client } = await serve()
		await deployThroughApi(client, { ask })

		// Act
		const started = await client.startRun({ ...userRun('ask'), abortSignal })
		await vi.waitFor(async () => {
			expect((await client.get(started.id, abortSignal)).pending).toHaveLength(1)
		}, duration.of('20s').to('ms'))
		await client.answer(started.id, 'story', 'ABC-1', abortSignal)
		await vi.waitFor(async () => {
			expect((await client.get(started.id, abortSignal)).status).toBe('succeeded')
		}, duration.of('20s').to('ms'))

		// Assert
		expect(await client.list(abortSignal)).toEqual([expect.objectContaining({ id: started.id, workflow: 'ask' })])
		expect(await client.events(started.id, abortSignal)).toEqual([expect.objectContaining({ type: 'input-answered', value: 'ABC-1' })])
	})

	test("gives a run's input, none for a run started without, and 404 for an unknown run", async () => {
		// Arrange
		const { client } = await serve()
		await deployThroughApi(client, { ask })
		const withInput = await client.startRun({ ...userRun('ask', { story: 'ABC-1' }), abortSignal })
		const withoutInput = await client.startRun({ ...userRun('ask'), abortSignal })

		// Act
		const given = await client.input(withInput.id, abortSignal)
		const none = await client.input(withoutInput.id, abortSignal)
		const unknown = client.input('run-000000000000', abortSignal)

		// Assert
		expect(given).toEqual({ story: 'ABC-1' })
		expect(none).toBeUndefined()
		await expect(unknown).rejects.toMatchObject({ status: 404 })
	})

	test('deploys an app, as the same version when the tarball is the same, and shows it', async () => {
		// Arrange
		const { client } = await serve()
		const folder = await builtApp({ ask })

		// Act
		const [deployed, again] = await withPackedApp(
			folder,
			async (tarball) => [await client.deploy(tarball, abortSignal), await client.deploy(tarball, abortSignal)],
			abortSignal,
		)
		const shownApp = await client.app(abortSignal)
		const stillMissing = await client.missingSettings(abortSignal)

		// Assert
		expect(again.version).toBe(deployed.version)
		const { missing, ...shown } = deployed
		expect(shownApp).toEqual(shown)
		expect(missing).toEqual([])
		expect(stillMissing).toEqual([])
		expect(deployed.manifest.description.triggers).toEqual([{ kind: 'user', id: 'ask', workflow: 'ask' }])
	})

	test('shows no app before the first deploy', async () => {
		// Arrange
		const { client } = await serve()

		// Act
		const shown = await client.app(abortSignal)

		// Assert
		expect(shown).toBeUndefined()
	})

	test('says no sandbox image is being built when no deploy builds one', async () => {
		// Arrange
		const { client } = await serve()
		await deployThroughApi(client, { ask })

		// Act
		const building = await client.building(abortSignal)

		// Assert
		expect(building).toBeUndefined()
	})

	test('streams which run changed, and closes with the stream still open', async () => {
		// Arrange
		const { client, served } = await serve()
		await deployThroughApi(client, { ask })
		const changes = await client.followEngine(abortSignal)
		let text = ''
		changes.on('data', (chunk: Buffer) => {
			text += chunk.toString('utf8')
		})

		// Act
		const started = await client.startRun({ ...userRun('ask'), abortSignal })
		await vi.waitFor(() => {
			expect(text).toContain(`event: run\ndata: {"id":"${started.id}"}`)
		}, duration.of('20s').to('ms'))
		const closing = served.close({ pause: duration.of('5s').toAbortSignal(), backend: duration.of('10s').toAbortSignal() })

		// Assert
		await expect(closing).resolves.toBeUndefined()
		expect(text.startsWith('event: ready\n')).toBe(true)
	})

	test('streams one run as it goes, and closes with the stream still open', async () => {
		// Arrange
		const { client, served } = await serve()
		await deployThroughApi(client, { ask })
		const started = await client.startRun({ ...userRun('ask'), abortSignal })
		const stream = await client.followRun(started.id, { abortSignal })
		let text = ''
		stream.on('data', (chunk: Buffer) => {
			text += chunk.toString('utf8')
		})

		// Act
		await vi.waitFor(() => {
			expect(text).toContain('"question":"Which story?"')
		}, duration.of('20s').to('ms'))
		const closing = served.close({ pause: duration.of('5s').toAbortSignal(), backend: duration.of('10s').toAbortSignal() })

		// Assert
		await expect(closing).resolves.toBeUndefined()
		expect(text.startsWith(`event: run\ndata: {"id":"${started.id}"`)).toBe(true)
	})

	test('lists the connectors it loaded, which of them sign in, and their sessions', async () => {
		// Arrange
		const { client } = await serve([
			{
				package: '@team/cloud',
				name: 'cloud',
				tools: [],
				signIn: () => Promise.resolve(),
				session: () => Promise.resolve({ status: 'signed-in' }),
			},
			{ package: 'tracker', name: 'tracker', tools: [] },
		])

		// Act
		const connectors = await client.connectors(abortSignal)

		// Assert
		expect(connectors).toEqual([
			{ name: 'cloud', package: '@team/cloud', signsIn: true, session: { status: 'signed-in' } },
			{ name: 'tracker', package: 'tracker', signsIn: false },
		])
	})

	test("serves a run's log, with what its host tools wrote, and the runtime's output while it runs", async () => {
		// Arrange
		const cloning = hostTool({ name: 'clone', input: z.object({}) }, (_input, context) => {
			context.log('$ git fetch --progress origin')
			return Promise.resolve({})
		})
		const { client } = await serve([{ package: 'code', name: 'code', tools: [cloning] }])
		await deployThroughApi(
			client,
			{
				chatty: runtimeScript(`
console.log('Checking out.')
const grant = await mailbox.takeGrant(abortSignal)
mailbox.send({ type: 'call', id: 'call-1', endpoint: grant.endpoint, token: grant.tokens[0], call: { type: 'tool', tool: 'clone', input: {}, event: 'attempt-3' } })
await mailbox.take('call-1', abortSignal)
${ask.slice(ask.indexOf("mailbox.send({ type: 'request'"))}`),
			},
			{ tools: ['clone'] },
		)
		const { id } = await client.startRun({ ...userRun('chatty'), abortSignal })
		await vi.waitFor(async () => {
			expect((await client.get(id, abortSignal)).pending).toHaveLength(1)
		}, duration.of('20s').to('ms'))

		// Act
		const output = await client.output(id, abortSignal)
		const log = await vi.waitFor(async () => {
			const page = await client.runLog(id, 0, abortSignal)
			expect(page.lines.map((line) => line.source)).toContain('clone')
			return page
		})
		const rest = await client.runLog(id, log.cursor, abortSignal)

		// Assert
		expect(output).toEqual({ sandbox: 'running', text: 'Checking out.' })
		expect(log.lines.map(({ source, text, event }) => ({ source, text, event }))).toContainEqual({
			source: 'clone',
			text: '$ git fetch --progress origin',
			event: 'attempt-3',
		})
		expect(log.lines[0]).toMatchObject({ source: 'engine', text: 'Making a sandbox on gvisor.' })
		expect(rest).toEqual({ lines: [], cursor: log.cursor, more: false })
	})

	test.each([
		['an unknown run', (client: ControlClient) => client.get('run-000000000000', abortSignal), 404],
		['an app that is not deployed', (client: ControlClient) => client.startRun({ ...userRun('develop'), abortSignal }), 404],
		['the settings of an app that is not deployed', (client: ControlClient) => client.missingSettings(abortSignal), 404],
		['deploying a tarball that is not there', (client: ControlClient) => client.deploy('/nowhere/app.tgz', abortSignal), 400],
		['resuming a run that is not paused', (client: ControlClient) => client.resume('run-000000000000', abortSignal), 404],
		['an answer without a value', (client: ControlClient) => client.answer('run-000000000000', 'story', undefined, abortSignal), 400],
		['the log of an unknown run', (client: ControlClient) => client.runLog('run-000000000000', 0, abortSignal), 404],
		['a log cursor that is not a count', (client: ControlClient) => client.runLog('run-000000000000', -1, abortSignal), 400],
	])('refuses %s with the right status', async (_name, call, status) => {
		// Arrange
		const { client } = await serve()

		// Act
		const calling = call(client)

		// Assert
		await expect(calling).rejects.toMatchObject({ status })
	})
})

describe.skipIf(process.platform !== 'linux')('the mesh-flow command with an engine', () => {
	test('deploys a built app, shows it and starts a run through one of its triggers', async () => {
		// Arrange
		const { client, home } = await serve()
		const folder = await builtApp({ ask })
		const printed = vi.spyOn(console, 'log').mockImplementation(() => undefined)
		// The CLI writes its log to stderr itself, so a progress bar can be drawn below it.
		const errors = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
		onTestFinished(() => {
			printed.mockRestore()
			errors.mockRestore()
			process.exitCode = undefined
		})
		const command = (...commandArguments: string[]) => main(['node', 'mesh-flow', '--home', home, ...commandArguments])

		// Act
		await command('deploy', folder)
		await command('app')
		await command('trigger', 'user', 'ask', '-p', '{"story":"ABC-1"}')
		await command('trigger', 'user', 'unlisted', '-p', '{}')

		// Assert
		expect(process.exitCode).toBe(1)
		expect(errors).toHaveBeenCalledWith(expect.stringContaining('has no user trigger unlisted'))
		const deployed = await client.app(abortSignal)
		expect(printed).toHaveBeenCalledWith(expect.stringContaining(`${deployed?.version ?? 'no version'}  built `))
		expect(await client.list(abortSignal)).toEqual([expect.objectContaining({ workflow: 'ask', trigger: { kind: 'user', id: 'ask' } })])
	})
})

describe('the mesh-flow command', () => {
	test('says when no engine is running', async () => {
		// Arrange
		const home = await temporaryDirectory()
		// The CLI writes its log to stderr itself, so a progress bar can be drawn below it.
		const errors = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
		onTestFinished(() => {
			errors.mockRestore()
			process.exitCode = undefined
		})

		// Act
		await main(['node', 'mesh-flow', '--home', home, 'list'])

		// Assert
		expect(errors).toHaveBeenCalledWith(expect.stringContaining('No engine is running'))
		expect(process.exitCode).toBe(1)
	})
})
