import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { duration } from '@mesh-flow/duration'
import type { SandboxBackend } from '@mesh-flow/sandbox'
import { neverSettles, settlesWithin, temporaryDirectory } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished, test, vi } from 'vitest'
import { openDeployment } from '../src/app/deployment.mts'
import { Engine, outputAnswerWithin } from '../src/engine/engine.mts'
import type { RunRecord, RunStatus } from '../src/runs/run-record.mts'
import { openRunStore, runDirectory, type RunStore } from '../src/runs/run-store.mts'
import { closeDeadlines } from './support/close-deadlines.mts'
import { deferred } from './support/deferred.mts'
import { hostBackend, hostSandboxLayout, isAlive, pidsOf } from './support/host-backend.mts'
import { deployTestApp, runtimeScript, userRun } from './support/test-app.mts'

const abortSignal = new AbortController().signal

/** How long a stopped read of a run's output may take to settle while its sandbox never answers. */
const promptly = duration.of('3s')

/** How long the engine may take to say a sandbox didn't answer. Keep it at `outputAnswerWithin` plus {@link promptly}. */
const notAnsweringWithin = duration.of('6s')

/** `backend`, with sandboxes whose `tail` never answers, as in one that hangs. */
function withHangingTail(backend: SandboxBackend): SandboxBackend {
	return {
		...backend,
		create: async (specification, createAbortSignal) => {
			const sandbox = await backend.create(specification, createAbortSignal)
			return {
				...sandbox,
				exec: (command, options) => (command[0] === 'tail' ? neverSettles() : sandbox.exec(command, options)),
			}
		},
	}
}

interface OpenEngineOptions {
	/** An engine home to open again. Default: a new one. */
	readonly home?: string
	/** Changes what the backend does. */
	readonly wrap?: (backend: SandboxBackend) => SandboxBackend
	/** Changes what the store does. */
	readonly wrapStore?: (store: RunStore) => RunStore
}

/** An engine on the host backend, with its own deployment, closed when the test ends. */
async function openEngine({ home, wrap = (backend) => backend, wrapStore = (store) => store }: OpenEngineOptions = {}) {
	const directory = home ?? (await temporaryDirectory())
	const host = hostBackend(path.join(directory, 'sandboxes'))
	const backend = { ...wrap(host), root: host.root }
	const store = wrapStore(openRunStore(path.join(directory, 'runs')))
	const deployment = await openDeployment(path.join(directory, 'app'), abortSignal)
	onTestFinished(() => deployment.close())
	const log = vi.fn<(message: string) => void>()
	const engine = await Engine.open({ backend, store, deployment, layout: hostSandboxLayout, log }, abortSignal)
	onTestFinished(() => engine.close(closeDeadlines()))
	return { engine, backend, store, deployment, log, home: directory }
}

async function untilStatus(engine: Engine, id: string, status: RunStatus): Promise<RunRecord> {
	return vi.waitFor(
		() => {
			const record = engine.get(id)
			if (record.status !== status) throw new Error(`Run is ${record.status}${record.error ? `: ${record.error}` : ''}`)
			return record
		},
		{ timeout: duration.of('20s').to('ms'), interval: 50 },
	)
}

async function untilPending(engine: Engine, id: string, requestId: string): Promise<void> {
	await vi.waitFor(
		() => {
			if (!engine.get(id).pending.some((request) => request.id === requestId)) throw new Error(`Not waiting for ${requestId} yet`)
		},
		{ timeout: duration.of('20s').to('ms'), interval: 50 },
	)
}

/** Asks for a story, then echoes the answer as an event and succeeds. */
const askAndEchoBody = `
mailbox.send({ type: 'request', request: { kind: 'input', id: 'story', question: 'Which story?', fields: { key: { type: 'string' } } } })
const answer = await mailbox.answer('story', abortSignal)
event('answered', 'input-answered', { value: answer.value })
mailbox.send({ type: 'succeeded' })
`

const askAndEcho = runtimeScript(askAndEchoBody)

describe.skipIf(process.platform !== 'linux')('Engine', () => {
	test('runs a workflow to the end, keeps its events and removes its sandbox', async () => {
		// Arrange
		const { deployment, engine, backend } = await openEngine()
		await deployTestApp(deployment, {
			hello: runtimeScript(
				`event('root', 'workflow-started')\nevent('child', 'log', { parentId: 'root' })\nmailbox.send({ type: 'succeeded' })`,
			),
		})

		// Act
		const started = await engine.startRun({ ...userRun('hello'), abortSignal })
		const finished = await untilStatus(engine, started.id, 'succeeded')

		// Assert
		expect(finished.app).toMatchObject({ entry: 'main.mts' })
		expect((await engine.events(started.id)).map((event) => event.type)).toEqual(['workflow-started', 'log'])
		expect(finished.sandbox).toBeUndefined()
		// The sandbox goes after the outcome is saved.
		await vi.waitFor(async () => {
			expect(await backend.list(abortSignal)).toEqual([])
		})
	})

	test("keeps a log of what it did for a run, and reads the runtime's output while its sandbox runs", async () => {
		// Arrange
		const { deployment, engine, store } = await openEngine()
		await deployTestApp(deployment, { chatty: runtimeScript(`console.log('Cloning the repository.')\n${askAndEchoBody}`) })
		const { id } = await engine.startRun({ ...userRun('chatty'), abortSignal })
		await untilPending(engine, id, 'story')

		// Act
		const output = await engine.output(id, abortSignal)
		await engine.stop(id, abortSignal)
		const afterStop = await engine.output(id, abortSignal)
		await store.flush()
		const log = await engine.runLog(id, 0)

		// Assert
		expect(output).toEqual({ sandbox: 'running', text: 'Cloning the repository.' })
		expect(afterStop).toEqual({ sandbox: 'not-running' })
		expect(log.lines.map((line) => `${line.source}: ${line.text}`)).toEqual([
			'engine: Making a sandbox on gvisor.',
			expect.stringMatching(/^engine: Made sandbox \S+\.$/),
			'engine: Uploading the app and starting the runtime.',
			'engine: The runtime started.',
			'engine: The run was stopped.',
		])
	})

	test("settles promptly when reading a run's output is aborted while its sandbox never answers", async () => {
		// Arrange
		const { deployment, engine } = await openEngine({ wrap: withHangingTail })
		await deployTestApp(deployment, { ask: askAndEcho })
		const { id } = await engine.startRun({ ...userRun('ask'), abortSignal })
		await untilPending(engine, id, 'story')
		const reading = new AbortController()

		// Act
		const output = engine.output(id, reading.signal)
		reading.abort(new Error('The page closed.'))

		// Assert
		await expect(settlesWithin(output, promptly)).rejects.toThrow('The page closed.')
	})

	test("says a run's sandbox didn't answer once reading its output takes too long", async () => {
		// Arrange
		const { deployment, engine } = await openEngine({ wrap: withHangingTail })
		await deployTestApp(deployment, { ask: askAndEcho })
		const { id } = await engine.startRun({ ...userRun('ask'), abortSignal })
		await untilPending(engine, id, 'story')

		// Act
		const output = await settlesWithin(engine.output(id, abortSignal), notAnsweringWithin)

		// Assert
		expect(output).toEqual({ sandbox: 'not-answering', within: String(outputAnswerWithin) })
	})

	test('starts one run for a key, also when it is asked twice at once', async () => {
		// Arrange
		const { deployment, engine } = await openEngine()
		await deployTestApp(deployment, { hello: runtimeScript(`mailbox.send({ type: 'succeeded' })`) })
		const options = { ...userRun('hello'), key: 'webhook team/hello/1', abortSignal }

		// Act
		const [first, second] = await Promise.all([engine.startRun(options), engine.startRun(options)])
		const later = await engine.startRun(options)

		// Assert
		expect(second.id).toBe(first.id)
		expect(later.id).toBe(first.id)
		expect(engine.list()).toHaveLength(1)
	})

	test('gives the entry file the workflow and its parameters, also on a restart', async () => {
		// Arrange
		const { deployment, engine } = await openEngine()
		await deployTestApp(
			deployment,
			{
				main: runtimeScript(
					`const start = await mailbox.readStart(abortSignal)\nmailbox.send({ type: 'failed', error: JSON.stringify(start) })`,
				),
			},
			{ triggers: [{ kind: 'user', id: 'greet', workflow: 'greet' }] },
		)
		const { id } = await engine.startRun({ ...userRun('greet'), input: { name: 'Ada' }, abortSignal })
		const first = await untilStatus(engine, id, 'failed')

		// Act
		await engine.restart(id, abortSignal)
		await vi.waitFor(() => {
			expect(engine.get(id).status).not.toBe('starting')
		})
		const second = await untilStatus(engine, id, 'failed')

		// Assert
		expect(JSON.parse(first.error ?? '')).toEqual({
			mode: 'run',
			workflow: 'greet',
			trigger: { kind: 'user', id: 'greet' },
			input: { name: 'Ada' },
		})
		expect(second.error).toBe(first.error)
	})

	test('relays an input request and its answer', async () => {
		// Arrange
		const { deployment, engine } = await openEngine()
		await deployTestApp(deployment, { ask: askAndEcho })
		const { id } = await engine.startRun({ ...userRun('ask'), abortSignal })
		await untilPending(engine, id, 'story')

		// Act
		await engine.answer(id, 'story', { key: 'ABC-1' }, abortSignal)
		await untilStatus(engine, id, 'succeeded')

		// Assert
		const events = await engine.events(id)
		expect(events).toEqual([expect.objectContaining({ type: 'input-answered', value: { key: 'ABC-1' } })])
	})

	test('refuses a second answer to a request while the first is on its way', async () => {
		// Arrange
		const { deployment, engine } = await openEngine()
		await deployTestApp(deployment, { ask: askAndEcho })
		const { id } = await engine.startRun({ ...userRun('ask'), abortSignal })
		await untilPending(engine, id, 'story')

		// Act
		const answers = await Promise.allSettled([
			engine.answer(id, 'story', 'first', abortSignal),
			engine.answer(id, 'story', 'second', abortSignal),
		])

		// Assert
		expect(answers.map((answer) => answer.status)).toEqual(['fulfilled', 'rejected'])
		expect(answers[1]).toMatchObject({ reason: { code: 'conflict' } })
	})

	test('refuses an answer to a request the run does not wait for', async () => {
		// Arrange
		const { deployment, engine } = await openEngine()
		await deployTestApp(deployment, { ask: askAndEcho })
		const { id } = await engine.startRun({ ...userRun('ask'), abortSignal })
		await untilPending(engine, id, 'story')

		// Act
		const answering = engine.answer(id, 'something-else', 1, abortSignal)

		// Assert
		await expect(answering).rejects.toMatchObject({ code: 'not-found' })
	})

	test('answers a wake request on its own clock', async () => {
		// Arrange
		const { deployment, engine } = await openEngine()
		await deployTestApp(deployment, {
			later: runtimeScript(`
const at = new Date(Date.now() + 300).toISOString()
mailbox.send({ type: 'request', request: { kind: 'wake', id: 'later', at } })
await mailbox.answer('later', abortSignal)
event('woke', 'woke', { early: Date.now() < Date.parse(at) })
mailbox.send({ type: 'succeeded' })
`),
		})

		// Act
		const { id } = await engine.startRun({ ...userRun('later'), abortSignal })
		await untilStatus(engine, id, 'succeeded')

		// Assert
		expect(await engine.events(id)).toEqual([expect.objectContaining({ type: 'woke', early: false })])
	})

	test('keeps how a run ended when removing its sandbox fails', async () => {
		// Arrange
		const { deployment, engine, log } = await openEngine({
			wrap: (backend) => ({ ...backend, remove: () => Promise.reject(new Error('device busy')) }),
		})
		await deployTestApp(deployment, { hello: runtimeScript(`mailbox.send({ type: 'succeeded' })`) })

		// Act
		const { id } = await engine.startRun({ ...userRun('hello'), abortSignal })
		const finished = await untilStatus(engine, id, 'succeeded')

		// Assert
		expect(finished.sandbox).toBeUndefined()
		await vi.waitFor(() => {
			expect(log).toHaveBeenCalledWith(expect.stringContaining('device busy'))
		})
	})

	test('archives a run that is over, keeps it, and takes it out of the archive on a restart', async () => {
		// Arrange
		const { deployment, engine } = await openEngine()
		await deployTestApp(
			deployment,
			{ main: runtimeScript(`await mailbox.readStart(abortSignal)\nmailbox.send({ type: 'failed', error: 'No dice.' })`) },
			{ triggers: [{ kind: 'user', id: 'greet', workflow: 'greet' }] },
		)
		const { id } = await engine.startRun({ ...userRun('greet'), abortSignal })
		await untilStatus(engine, id, 'failed')

		// Act
		const archived = await engine.archive(id, abortSignal)
		const again = await engine.archive(id, abortSignal)
		const unarchived = await engine.unarchive(id, abortSignal)
		await engine.archive(id, abortSignal)
		const restarted = await engine.restart(id, abortSignal)

		// Assert
		expect(archived.archivedAt).toBeDefined()
		expect(again.archivedAt).toBe(archived.archivedAt)
		expect(unarchived.archivedAt).toBeUndefined()
		expect(restarted.archivedAt).toBeUndefined()
		expect(engine.list().map((record) => record.id)).toEqual([id])
	})

	test('keeps a run archived when the engine opens its home again, and refuses to unarchive an unknown run', async () => {
		// Arrange
		const first = await openEngine()
		await deployTestApp(
			first.deployment,
			{ main: runtimeScript(`await mailbox.readStart(abortSignal)\nmailbox.send({ type: 'failed', error: 'No dice.' })`) },
			{ triggers: [{ kind: 'user', id: 'greet', workflow: 'greet' }] },
		)
		const { id } = await first.engine.startRun({ ...userRun('greet'), abortSignal })
		await untilStatus(first.engine, id, 'failed')
		const archived = await first.engine.archive(id, abortSignal)
		await first.engine.close(closeDeadlines())

		// Act
		const second = await openEngine({ home: first.home })
		const reopened = second.engine.get(id)
		const unarchiving = second.engine.unarchive('run-000000000000', abortSignal)

		// Assert
		expect(reopened.archivedAt).toBe(archived.archivedAt)
		await expect(unarchiving).rejects.toMatchObject({ code: 'not-found' })
	})

	test('refuses to archive a run that is not over', async () => {
		// Arrange
		const { deployment, engine } = await openEngine()
		await deployTestApp(
			deployment,
			{ main: runtimeScript(`await mailbox.readStart(abortSignal)\nawait new Promise(() => undefined)`) },
			{ triggers: [{ kind: 'user', id: 'greet', workflow: 'greet' }] },
		)
		const { id } = await engine.startRun({ ...userRun('greet'), abortSignal })
		await untilStatus(engine, id, 'running')

		// Act
		const archiving = engine.archive(id, abortSignal)

		// Assert
		await expect(archiving).rejects.toThrow(`Run ${id} is running.`)
	})

	test('does not let a wake of a failed attempt answer the restarted one', async () => {
		// Arrange
		const marker = path.join(await temporaryDirectory(), 'attempted')
		const { deployment, engine } = await openEngine()
		await deployTestApp(deployment, {
			later: runtimeScript(`
const { existsSync, writeFileSync } = await import('node:fs')
const restarted = existsSync(${JSON.stringify(marker)})
writeFileSync(${JSON.stringify(marker)}, '')
const at = new Date(Date.now() + (restarted ? 3_000 : 1_000)).toISOString()
mailbox.send({ type: 'request', request: { kind: 'wake', id: 'later', at } })
if (!restarted) {
	await new Promise((resolve) => setTimeout(resolve, duration.of('300ms').to('ms')))
	mailbox.send({ type: 'failed', error: 'A parallel branch threw.' })
} else {
	await mailbox.answer('later', abortSignal)
	event('woke', 'woke', { early: Date.now() < Date.parse(at) })
	mailbox.send({ type: 'succeeded' })
}
`),
		})
		const { id } = await engine.startRun({ ...userRun('later'), abortSignal })
		await untilStatus(engine, id, 'failed')

		// Act
		await engine.restart(id, abortSignal)
		await untilStatus(engine, id, 'succeeded')

		// Assert
		expect(await engine.events(id)).toEqual([
			expect.objectContaining({ type: 'run-restarted' }),
			expect.objectContaining({ type: 'woke', early: false }),
		])
	})

	test('fails a run whose runtime reports a failure', async () => {
		// Arrange
		const { deployment, engine, backend } = await openEngine()
		await deployTestApp(deployment, {
			broken: runtimeScript(`mailbox.send({ type: 'failed', error: 'The plan was rejected.' })`),
		})

		// Act
		const { id } = await engine.startRun({ ...userRun('broken'), abortSignal })
		const failed = await untilStatus(engine, id, 'failed')

		// Assert
		expect(failed.error).toBe('The plan was rejected.')
		// The sandbox goes after the outcome is saved.
		await vi.waitFor(async () => {
			expect(await backend.list(abortSignal)).toEqual([])
		})
	})

	test('fails a run whose runtime exits without an outcome, with the end of its log', async () => {
		// Arrange
		const { deployment, engine } = await openEngine()
		await deployTestApp(deployment, { crash: runtimeScript(`console.error('out of cheese')\nprocess.exit(2)`) })

		// Act
		const { id } = await engine.startRun({ ...userRun('crash'), abortSignal })
		const failed = await untilStatus(engine, id, 'failed')

		// Assert
		expect(failed.error).toContain('exited without saying how the run ended')
		expect(failed.error).toContain('out of cheese')
	})

	test('removes a run directory without a record when it opens', async () => {
		// Arrange
		const home = await temporaryDirectory()
		const orphan = runDirectory(path.join(home, 'runs'), 'run-00000000000a')
		await mkdir(orphan, { recursive: true })
		await writeFile(path.join(orphan, 'start.json'), '{}')

		// Act
		const { engine } = await openEngine({ home })

		// Assert
		expect(existsSync(orphan)).toBe(false)
		expect(engine.list()).toEqual([])
	})

	test('refuses an app that is not deployed, and a trigger its version does not list', async () => {
		// Arrange
		const empty = await openEngine()
		const deployed = await openEngine()
		const { version } = await deployTestApp(deployed.deployment, { hello: runtimeScript(`mailbox.send({ type: 'succeeded' })`) })

		// Act
		const undeployed = empty.engine.startRun({ ...userRun('hello'), abortSignal })
		const unlisted = deployed.engine.startRun({ ...userRun('missing'), abortSignal })

		// Assert
		await expect(undeployed).rejects.toMatchObject({ code: 'not-found', message: 'There is no app: deploy it first.' })
		await expect(unlisted).rejects.toMatchObject({
			code: 'not-found',
			message: `Version ${version} of the app has no user trigger missing.`,
		})
		expect([...empty.engine.list(), ...deployed.engine.list()]).toEqual([])
	})

	test('stops a run and removes its sandbox', async () => {
		// Arrange
		const { deployment, engine, backend } = await openEngine()
		await deployTestApp(deployment, { ask: askAndEcho })
		const { id } = await engine.startRun({ ...userRun('ask'), abortSignal })
		await untilPending(engine, id, 'story')
		const sandbox = engine.get(id).sandbox?.id ?? ''
		const [runtime = 0] = await pidsOf(backend.root, sandbox)

		// Act
		const stopped = await engine.stop(id, abortSignal)

		// Assert
		expect(stopped).toMatchObject({ status: 'stopped', pending: [] })
		expect(await backend.list(abortSignal)).toEqual([])
		await vi.waitFor(() => {
			expect(isAlive(runtime)).toBe(false)
		})
	})

	test('finishes stopping a run when the caller stops waiting', async () => {
		// Arrange
		const { deployment, engine, backend } = await openEngine()
		await deployTestApp(deployment, { ask: askAndEcho })
		const { id } = await engine.startRun({ ...userRun('ask'), abortSignal })
		await untilPending(engine, id, 'story')

		// Act
		const stopping = engine.stop(id, AbortSignal.abort(new Error('Ctrl+C')))

		// Assert
		await expect(stopping).rejects.toThrow('Ctrl+C')
		await untilStatus(engine, id, 'stopped')
		await vi.waitFor(async () => {
			expect(await backend.list(abortSignal)).toEqual([])
		})
	})

	test('starts a run whole from the version it copies while another is deployed, then removes that version', async () => {
		// Arrange
		const copying = deferred<undefined>()
		const copyStarted = deferred<undefined>()
		const { deployment, engine } = await openEngine({
			wrapStore: (store) => ({
				...store,
				saveApp: async (id, tarball, saveAbortSignal) => {
					copyStarted.resolve(undefined)
					await copying.promise
					return store.saveApp(id, tarball, saveAbortSignal)
				},
			}),
		})
		const first = await deployTestApp(deployment, { ask: askAndEcho })

		// Act
		const starting = engine.startRun({ ...userRun('ask'), abortSignal })
		await copyStarted.promise
		await deployTestApp(deployment, { ask: askAndEcho, other: runtimeScript('') })
		const keptWhileCopying = existsSync(first.tarball)
		copying.resolve(undefined)
		const { id } = await starting
		await untilPending(engine, id, 'story')

		// Assert
		expect(keptWhileCopying).toBe(true)
		expect(engine.get(id).app.version).toBe(first.version)
		await vi.waitFor(() => {
			expect(existsSync(path.dirname(first.tarball))).toBe(false)
		})
	})

	test('keeps a run stopped that was stopped while its restart was being saved', async () => {
		// Arrange
		const held = deferred<undefined>()
		let holding = false
		const { deployment, engine, backend } = await openEngine({
			wrapStore: (store) => ({
				...store,
				save: async (record) => {
					if (holding && record.status === 'starting') await held.promise
					return store.save(record)
				},
			}),
		})
		await deployTestApp(deployment, { ask: askAndEcho })
		const { id } = await engine.startRun({ ...userRun('ask'), abortSignal })
		await untilPending(engine, id, 'story')
		await engine.stop(id, abortSignal)

		holding = true

		// Act
		const restarting = engine.restart(id, abortSignal)
		const stopping = engine.stop(id, abortSignal)
		held.resolve(undefined)
		await restarting
		const stopped = await stopping

		// Assert
		expect(stopped.status).toBe('stopped')
		await delay(duration.of('500ms').to('ms'))
		expect(engine.get(id).status).toBe('stopped')
		expect(await backend.list(abortSignal)).toEqual([])
	})

	test('refuses a second resume while the first is under way', async () => {
		// Arrange
		const first = await openEngine()
		await deployTestApp(first.deployment, { ask: askAndEcho })
		const { id } = await first.engine.startRun({ ...userRun('ask'), abortSignal })
		await untilPending(first.engine, id, 'story')
		await first.engine.close(closeDeadlines())
		const second = await openEngine({ home: first.home })

		// Act
		const resumes = await Promise.allSettled([second.engine.resume(id, abortSignal), second.engine.resume(id, abortSignal)])

		// Assert
		expect(resumes.map((resume) => resume.status)).toEqual(['fulfilled', 'rejected'])
		expect(resumes[1]).toMatchObject({ reason: { code: 'conflict' } })
	})

	test('pauses a waiting run on close and resumes it after a restart of the engine', async () => {
		// Arrange
		const first = await openEngine()
		await deployTestApp(first.deployment, { ask: askAndEcho })
		const { id } = await first.engine.startRun({ ...userRun('ask'), abortSignal })
		await untilPending(first.engine, id, 'story')
		await first.engine.close(closeDeadlines())
		const second = await openEngine({ home: first.home })

		// Act
		const resumed = await second.engine.resume(id, abortSignal)
		await second.engine.answer(id, 'story', 'after the restart', abortSignal)
		await untilStatus(second.engine, id, 'succeeded')

		// Assert
		expect(resumed.pending).toEqual([expect.objectContaining({ id: 'story' })])
		expect(await second.engine.events(id)).toEqual([expect.objectContaining({ value: 'after the restart' })])
	})

	test('restarts a stopped run from the top, with the code it first ran', async () => {
		// Arrange
		const { deployment, engine } = await openEngine()
		await deployTestApp(deployment, { ask: askAndEcho })
		const { id } = await engine.startRun({ ...userRun('ask'), abortSignal })
		await untilPending(engine, id, 'story')
		await engine.stop(id, abortSignal)
		await deployTestApp(deployment, { ask: runtimeScript(`mailbox.send({ type: 'failed', error: 'the new version' })`) })

		// Act
		await engine.restart(id, abortSignal)
		await untilPending(engine, id, 'story')
		await engine.answer(id, 'story', 'second try', abortSignal)
		await untilStatus(engine, id, 'succeeded')

		// Assert
		expect((await engine.events(id)).map((event) => event.type)).toEqual(['run-restarted', 'input-answered'])
	})
})
