import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import type { SandboxBackend } from '@mesh-flow/sandbox'
import { settlesWithin, temporaryDirectory } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished, test, vi } from 'vitest'
import { withPackedApp } from '../src/cli/with-packed-app.mts'
import { controlClient } from '../src/control/control-client.mts'
import { controlSocketPath } from '../src/control/control-socket.mts'
import { serveEngine } from '../src/serve/serve-engine.mts'
import { closeDeadlines } from './support/close-deadlines.mts'
import { deferred } from './support/deferred.mts'
import { dockerfileApp, firstSourceHash, pinnedDigest } from './support/dockerfile-app.mts'
import { exitOf, startEngineProcess } from './support/engine-process.mts'
import { hostBackend, hostSandboxLayout, isAlive, pidsOf } from './support/host-backend.mts'
import { deployThroughApi, runtimeScript, userRun } from './support/test-app.mts'

const abortSignal = new AbortController().signal

/** How soon an engine with a run to pause has to close: well within its deadlines. */
const promptly = duration.of('5s')

const ask = runtimeScript(`
mailbox.send({ type: 'request', request: { kind: 'input', id: 'story', question: 'Which story?', fields: {} } })
await mailbox.answer('story', abortSignal)
mailbox.send({ type: 'succeeded' })
`)

/** Serves an engine on the host backend in this process, closed when the test ends. */
async function serveHere(home: string, backend: SandboxBackend = hostBackend(path.join(home, 'sandboxes'))) {
	const served = await serveEngine({
		keychain: false,
		home,
		backend,
		layout: hostSandboxLayout,
		abortSignal,
	})
	onTestFinished(() => served.close(closeDeadlines()))
	return served
}

/** Starts a run in an engine process and waits until it asks for input. Returns the runtime's pid. */
async function startWaitingRun(home: string) {
	const client = controlClient(controlSocketPath(home))
	await deployThroughApi(client, { ask })
	const { id } = await client.startRun({ ...userRun('ask'), abortSignal })
	const record = await vi.waitFor(
		async () => {
			const current = await client.get(id, abortSignal)
			if (current.pending.length === 0) throw new Error(`Run is ${current.status}`)
			return current
		},
		{ timeout: duration.of('20s').to('ms'), interval: 100 },
	)
	const sandbox = record.sandbox?.id ?? ''
	const [runtime = 0] = await pidsOf(path.join(home, 'sandboxes'), sandbox)
	return { id, sandbox, runtime }
}

describe.skipIf(process.platform !== 'linux')('the engine as a process', () => {
	test('cleans up on the next start after it was killed with SIGKILL', async () => {
		// Arrange
		const home = await temporaryDirectory()
		const engine = await startEngineProcess(home)
		const run = await startWaitingRun(home)
		engine.kill('SIGKILL')
		await exitOf(engine)
		const leftBehind = isAlive(run.runtime)

		// Act
		const served = await serveHere(home)

		// Assert
		expect(leftBehind).toBe(true)
		expect(served.engine.list()).toEqual([expect.objectContaining({ id: run.id, status: 'restartable', pending: [] })])
		await vi.waitFor(() => {
			expect(isAlive(run.runtime)).toBe(false)
		})
	})

	test('pauses the running sandboxes on SIGINT, and resumes them after a restart', async () => {
		// Arrange
		const home = await temporaryDirectory()
		const engine = await startEngineProcess(home)
		const run = await startWaitingRun(home)

		// Act
		engine.kill('SIGINT')
		const exitCode = await exitOf(engine)
		const served = await serveHere(home)
		const paused = served.engine.get(run.id)
		await served.engine.resume(run.id, abortSignal)
		await served.engine.answer(run.id, 'story', 'resumed', abortSignal)

		// Assert
		expect(exitCode).toBe(0)
		expect(paused.status).toBe('paused')
		await vi.waitFor(() => {
			expect(served.engine.get(run.id).status).toBe('succeeded')
		}, duration.of('20s').to('ms'))
	})

	test('pauses running runs when it closes while an image import never settles', async () => {
		// Arrange
		const home = await temporaryDirectory()
		const importing = deferred<undefined>()
		const closed = deferred<undefined>()
		const backend = hostBackend(path.join(home, 'sandboxes'))
		const served = await serveHere(home, {
			...backend,
			// As the real backends: only their close stops an import, and a removal waits for it.
			importImage: async () => {
				importing.resolve(undefined)
				await closed.promise
				throw new Error('The backend is closed.')
			},
			removeImage: async () => {
				await closed.promise
			},
			close: async (closeAbortSignal) => {
				await backend.close(closeAbortSignal)
				closed.resolve(undefined)
			},
		})
		const run = await startWaitingRun(home)
		const folder = await dockerfileApp({ ask }, firstSourceHash, `FROM node:26-slim@${pinnedDigest}\nRUN echo ready\n`)
		const deploying = withPackedApp(folder, (tarball) => served.deployment.deploy(tarball, abortSignal), abortSignal)
		deploying.catch(() => undefined)
		await importing.promise

		// Act
		await settlesWithin(served.close(closeDeadlines()), promptly)

		// Assert
		expect(served.engine.get(run.id).status).toBe('paused')
		await expect(deploying).rejects.toThrow()
	})

	test('refuses to start a second engine on the same home', async () => {
		// Arrange
		const home = await temporaryDirectory()
		await startEngineProcess(home)

		// Act
		const second = serveEngine({ keychain: false, home, backend: hostBackend(path.join(home, 'sandboxes')), abortSignal })

		// Assert
		await expect(second).rejects.toThrow('already running')
	})
})
