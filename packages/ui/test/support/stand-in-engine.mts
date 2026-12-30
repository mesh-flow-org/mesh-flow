import { createServer, type Server } from 'node:http'
import { getRequestListener } from '@hono/node-server'
import {
	controlSocketPath,
	engineEventStream,
	openEngineGatewayHome,
	RunRecord,
	runEventStream,
	type RunLogLine,
	type ShownConnector,
	type ShownSession,
	type SignInTarget,
} from '@mesh-flow/engine'
import type { MissingSetting } from '@mesh-flow/gateway'
import { neverSettles } from '@mesh-flow/test-support'
import { Hono } from 'hono'
import { onTestFinished } from 'vitest'
import { z } from 'zod'
import { signInKey } from '../../app/src/_shared/sign-in-target.mts'
import { stepTimeout } from './step-timeout.mts'

/** The cron of the stand-in app's schedule. */
export const standInSchedule = '0 3 * * *'

const builtAt = '2026-11-23T08:00:00.000Z'

/** Where a run record keeps its usage: `liveUsage` while it goes on, `usage` once it's over. */
const usageFields = { live: 'liveUsage', final: 'usage' } as const

/** The model the stand-in's agent uses. */
export const standInModel = 'claude-sonnet-5-5'

/** What each request of the stand-in's model reads. */
export const inputTokensPerRequest = 100
/** Output tokens a stand-in model request uses. */
const outputTokensPerRequest = 10

/** What the stand-in's one model used over so many requests. */
const modelUsage = (requests: number) => ({
	requests,
	inputTokens: requests * inputTokensPerRequest,
	outputTokens: requests * outputTokensPerRequest,
	cacheReadTokens: 0,
	cacheWriteTokens: 0,
	costUsd: 0,
})

/**
 * The app the stand-in has deployed: one workflow that needs a GitHub token and a key for its
 * agent's provider, started by two buttons, a webhook without its secret, and a schedule.
 */
const app = {
	version: 'v1',
	manifest: {
		entry: 'main.mjs',
		platform: { os: 'linux', cpu: 'x64' },
		builtAt,
		description: {
			sandbox: { image: 'node:26', cpus: 1, memoryMb: 512, registries: [] },
			workflows: [
				{
					name: 'fix-issue',
					parameters: {
						type: 'object',
						properties: {
							issue: {
								type: 'object',
								description: 'The issue to fix',
								properties: {
									repository: { type: 'string', const: 'octo/dice' },
									number: { type: 'integer', exclusiveMinimum: 0 },
								},
								required: ['repository', 'number'],
							},
						},
						required: ['issue'],
					},
				},
			],
			triggers: [
				{ kind: 'user', id: 'fix-issue', workflow: 'fix-issue' },
				{ kind: 'user', id: 'retry-issue', workflow: 'fix-issue' },
				{
					kind: 'webhook',
					id: 'issue-opened',
					workflow: 'fix-issue',
					payload: { type: 'object' },
					signature: { scheme: 'hmac-sha256', header: 'x-hub-signature-256', prefix: 'sha256=' },
				},
				{ kind: 'schedule', id: 'nightly', workflow: 'fix-issue', cron: standInSchedule },
			],
			tools: [],
			providers: [
				{ name: 'anthropic', kind: 'anthropic' },
				{ name: 'proxy', kind: 'openrouter', baseUrl: 'https://llm-proxy.example.com/api/v1' },
			],
			models: [[standInModel]],
		},
	},
}

/** An event of a run's tree. */
interface StandInEvent {
	readonly id: string
	readonly type: string
	readonly at: string
	readonly parentId?: string
	readonly [field: string]: unknown
}

interface StandInRun {
	id: string
	status: string
	pending: unknown[]
	events: StandInEvent[]
	updatedAt: string
	archivedAt?: string | undefined
	input?: unknown
	/** The app version it started on. */
	version: string
	usage?: { kind: keyof typeof usageFields; requests: number } | undefined
	/** Its log, as the engine keeps it. */
	log: RunLogLine[]
	/** What its runtime wrote, while it runs. */
	output: string
	/** Whether reading its output answers. */
	outputAnswers: boolean
}

/** How many lines of a run's log the stand-in answers with at once: a few, so the page has to ask for more. */
const standInLogPageLines = 2

/** The width of the number after the `f` in a stand-in run id, so the id is as long as the engine's. */
const runNumberWidth = 11

/**
 * The id of the stand-in's `position`th run it starts with, from 1. The `f` keeps these apart from
 * the runs a test starts.
 */
export function standInRunId(position: number): string {
	return `run-f${String(position).padStart(runNumberWidth, '0')}`
}

/** The runs the engine's `archive` takes: those that are over. */
const finishedStatuses = new Set(['succeeded', 'failed', 'stopped', 'skipped'])

/** A run the stand-in engine has already. */
interface StandInRunSeed {
	/** Its status, such as `stopped`. */
	readonly status: string
	/** The app version it started on, the deployed one unless given. */
	readonly version?: string
	/** What it did so far, as the runtime's events. Default: nothing. */
	readonly events?: readonly StandInEvent[]
	/** What its runtime wrote so far, which the engine reads while the run runs. Default: nothing. */
	readonly output?: string
	/** Whether reading its output answers: a sandbox that hangs never does. Default: it answers. */
	readonly outputAnswers?: boolean
}

/** What a test can do to the stand-in engine while the UI runs against it. */
export interface StandInEngine {
	/** Changes run `id`'s status, as the engine would, and tells the UI. */
	readonly setStatus: (id: string, status: string) => void
	/** Changes the session of the connector `name`, as a sign-in or its end would, and tells the UI. */
	readonly setSession: (name: string, session: ShownSession) => void
	/** Replaces the sign-ins under way, as a sign-in that hands out a code or ends would, and tells the UI. */
	readonly setSignIns: (signIns: readonly StandInSignIn[]) => void
	/** Starts or ends a sandbox image build, as a deploy would, and tells the UI. */
	readonly setBuilding: (underWay: boolean) => void
	/** Stores a credential as the command line would, which tells the UI nothing. */
	readonly setCredential: (name: string, value: string) => Promise<void>
	/**
	 * Writes a line to run `id`'s log, as a host tool's call of run event `eventId` would, which tells
	 * the UI nothing: the pages ask.
	 */
	readonly writeLog: (id: string, source: string, text: string, eventId?: string) => void
}

/** A sign-in under way, as the engine lists it. */
export interface StandInSignIn {
	readonly connector: string
	readonly site?: string
	readonly prompt?: { readonly url: string; readonly code: string; readonly expiresAt: string }
}

/** What the stand-in engine starts with besides its app. */
export interface StandInOptions {
	/** Runs it has already, such as a stopped one to archive. */
	readonly runs?: readonly StandInRunSeed[]
	/** The connectors it loaded. Default: none. */
	readonly connectors?: readonly ShownConnector[]
	/** What the app still needs besides the anthropic key and github/token until they're set, such as a connector. Default: none. */
	readonly missing?: readonly MissingSetting[]
}

/** Adds each listener to `added` until its abort signal aborts. */
function listenUntilAborted<Value>(added: Set<(value: Value) => void>) {
	return (listener: (value: Value) => void, abortSignal: AbortSignal) => {
		added.add(listener)
		abortSignal.addEventListener(
			'abort',
			() => {
				added.delete(listener)
			},
			{ once: true },
		)
	}
}

/**
 * A stand-in for the engine on the home's control socket, for the UI's tests: it answers the routes
 * the UI calls, with one app whose run asks one question, and streams its changes. It reads the
 * home's credentials, as the engine does, so the wizard asks for the token until it's set.
 */
export async function standInEngine(home: string, options: StandInOptions = {}): Promise<StandInEngine> {
	const runs = new Map<string, StandInRun>(
		(options.runs ?? []).map(({ status, version = app.version, events = [], output = '', outputAnswers = true }, index) => {
			const id = standInRunId(index + 1)
			return [id, { id, status, pending: [], events: [...events], updatedAt: builtAt, version, log: [], output, outputAnswers }]
		}),
	)
	const listeners = new Set<(id: string) => void>()
	const connectors = (options.connectors ?? []).map((connector) => ({ ...connector }))
	const sessionListeners = new Set<(connector: string) => void>()
	const signInListeners = new Set<(target: SignInTarget) => void>()
	const onSignInChange = listenUntilAborted(signInListeners)
	const buildingListeners = new Set<(value: undefined) => void>()
	let building: { readonly since: string } | null = null
	let signIns: readonly StandInSignIn[] = []
	const changed = (run: StandInRun) => {
		run.updatedAt = new Date().toISOString()
		for (const listener of listeners) listener(run.id)
	}
	const record = (run: StandInRun) =>
		RunRecord.parse({
			id: run.id,
			workflow: 'fix-issue',
			trigger: { kind: 'user', id: 'fix-issue' },
			app: {
				version: run.version,
				entry: 'main.mjs',
				sandbox: { image: 'node:26', cpus: 1, memoryMb: 512 },
				tools: [],
				registries: [],
				providers: [],
			},
			status: run.status,
			...(run.archivedAt === undefined ? {} : { archivedAt: run.archivedAt }),
			...(run.usage === undefined ? {} : { [usageFields[run.usage.kind]]: { [standInModel]: modelUsage(run.usage.requests) } }),
			cursor: 0,
			pending: run.pending,
			createdAt: builtAt,
			updatedAt: run.updatedAt,
		})
	const event = (run: StandInRun, type: string, parentId: string | undefined, fields: Record<string, unknown> = {}) => {
		const id = `1-${String(run.events.length + 1)}`
		run.events.push({ ...fields, id, type, at: new Date().toISOString(), ...(parentId === undefined ? {} : { parentId }) })
		return id
	}
	const found = (id: string) => {
		const run = runs.get(id)
		if (run === undefined) throw new Error(`There is no run ${id}.`)
		return run
	}

	const api = new Hono()
	api.get('/app', (context) => context.json(app))
	api.get('/app/building', (context) => context.json(building))
	api.get('/app/missing', async (context) => {
		const gatewayHome = await openEngineGatewayHome(home, context.req.raw.signal, { keychain: false })
		const names = await gatewayHome.credentials.names(context.req.raw.signal)
		const providerKey = {
			message: `Provider anthropic offers model ${standInModel} but has no API key. Set it with \`mesh-flow provider key anthropic\`.`,
			fix: { kind: 'provider-key', provider: 'anthropic' },
		}
		const githubToken = {
			message: 'Set github/token: `mesh-flow credential set github/token`',
			fix: { kind: 'credential', name: 'github/token' },
		}
		return context.json([
			...(names.includes('provider/anthropic') ? [] : [providerKey]),
			...(names.includes('github/token') ? [] : [githubToken]),
			...(options.missing ?? []),
		])
	})
	api.post('/runs', async (context) => {
		const { input } = z
			.object({ input: z.object({ issue: z.object({ repository: z.string(), number: z.number() }) }) })
			.parse(await context.req.json())
		const run: StandInRun = {
			id: `run-${String(runs.size + 1).padStart(12, '0')}`,
			status: 'running',
			pending: [],
			events: [],
			updatedAt: builtAt,
			input,
			version: app.version,
			log: [],
			output: '',
			outputAnswers: true,
		}
		runs.set(run.id, run)
		const root = event(run, 'workflow', undefined, { workflow: 'fix-issue' })
		const call = event(run, 'tool-call', root, { tool: 'githubIssue', from: 'code', input })
		event(run, 'tool-call-succeeded', call, {
			title: `Collected issue ${input.issue.repository}#${String(input.issue.number)}`,
			result: '{"title":"The dice roll a 7"}',
		})
		// What a sandbox writes can carry markup meant to run in the page: it has to show as text.
		const loop = event(run, 'loop', root, { model: standInModel })
		event(run, 'turn', loop, { turn: 1, text: '<script>window.injected = true</script>' })
		event(run, 'tool-call', loop, {
			tool: 'read',
			from: 'agent',
			input: { path: 'README.md' },
			failed: false,
			result: '<img src=x onerror="window.injected = true">',
		})
		event(run, 'loop-succeeded', loop)
		run.usage = { kind: 'live', requests: 1 }
		event(run, 'input', root, { question: 'Which die is wrong?' })
		run.pending = [{ kind: 'input', id: 'input-1', question: 'Which die is wrong?', fields: { answer: { type: 'string' } } }]
		changed(run)
		return context.json(record(run), 201)
	})
	api.get('/runs', (context) => context.json([...runs.values()].map(record)))
	api.get('/runs/:run', (context) => context.json(record(found(context.req.param('run')))))
	api.get('/runs/:run/log', (context) => {
		const after = Number(context.req.query('after') ?? '0')
		const { log } = found(context.req.param('run'))
		const lines = log.slice(after, after + standInLogPageLines)
		const cursor = after + lines.length
		return context.json({ lines, cursor, more: cursor < log.length })
	})
	api.get('/runs/:run/output', (context) => {
		const run = found(context.req.param('run'))
		if (!run.outputAnswers) return neverSettles<Response>()
		return context.json(run.status === 'running' ? { sandbox: 'running', text: run.output } : { sandbox: 'not-running' })
	})
	api.get('/runs/:run/input', (context) => context.json({ input: found(context.req.param('run')).input }))
	api.get('/runs/:run/events', (context) =>
		context.req.header('accept')?.includes('text/event-stream') === true
			? followRun(context, context.req.param('run'))
			: context.json(found(context.req.param('run')).events),
	)
	api.post('/runs/:run/answers/:request', async (context) => {
		const run = found(context.req.param('run'))
		const { value } = z.object({ value: z.object({ answer: z.string() }) }).parse(await context.req.json())
		const input = String(run.events.find(({ type }) => type === 'input')?.id)
		event(run, 'input-answered', input, { request: 'input-1' })
		event(run, 'input-succeeded', input)
		event(run, 'workflow-succeeded', '1-1', { answer: value.answer })
		run.pending = []
		run.status = 'succeeded'
		run.usage = { kind: 'final', requests: 2 }
		changed(run)
		return context.json(record(run))
	})
	api.post('/runs/:run/restart', (context) => {
		const run = found(context.req.param('run'))
		run.status = 'starting'
		run.archivedAt = undefined
		changed(run)
		return context.json(record(run))
	})
	api.post('/runs/:run/archive', (context) => {
		const run = found(context.req.param('run'))
		// As the engine: only a run that's over is archived.
		if (!finishedStatuses.has(run.status)) return context.json({ error: `Run ${run.id} is ${run.status}.` }, 409)
		run.archivedAt = new Date().toISOString()
		changed(run)
		return context.json(record(run))
	})
	api.post('/runs/:run/unarchive', (context) => {
		const run = found(context.req.param('run'))
		run.archivedAt = undefined
		changed(run)
		return context.json(record(run))
	})
	api.get('/sign-ins', (context) => context.json(signIns))
	// As the engine does: answers once the connector's sign-in handed out a code and is over.
	api.post('/sign-ins/:connector', async (context) => {
		const connector = context.req.param('connector')
		const { site } = z.object({ site: z.string().optional() }).parse(await context.req.json())
		const { promise: over, resolve } = Promise.withResolvers<undefined>()
		const untilOver = new AbortController()
		let wasUnderWay = false
		const isThisOne = (target: SignInTarget) => target.connector === connector && target.site === site
		onSignInChange(
			(target) => {
				if (!isThisOne(target)) return
				const isUnderWay = signIns.some(isThisOne)
				if (isUnderWay) wasUnderWay = true
				else if (wasUnderWay) resolve(undefined)
			},
			AbortSignal.any([context.req.raw.signal, untilOver.signal]),
		)
		context.req.raw.signal.addEventListener(
			'abort',
			() => {
				resolve(undefined)
			},
			{ once: true, signal: untilOver.signal },
		)
		await over
		untilOver.abort()
		return context.json({ signedIn: connector })
	})
	api.get('/connectors', (context) => context.json(connectors))
	const onRunChange = listenUntilAborted(listeners)
	const onBuildingChange = listenUntilAborted(buildingListeners)
	api.get(
		'/events',
		engineEventStream({
			onRunChange,
			onSignInChange,
			onSessionChange: listenUntilAborted(sessionListeners),
			onBuildingChange,
		}),
	)
	const followRun = runEventStream({
		find: (id) => {
			const run = runs.get(id)
			return run === undefined ? undefined : record(run)
		},
		events: (id) => Promise.resolve(found(id).events),
		onRunChange,
		onSignInChange,
		onBuildingChange,
	})
	const listener = getRequestListener(api.fetch)
	const server: Server = createServer((incoming, outgoing) => {
		void listener(incoming, outgoing)
	})
	await new Promise<void>((resolve) => server.listen(controlSocketPath(home), resolve))
	onTestFinished(
		() =>
			new Promise<void>((resolve) => {
				server.close(() => {
					resolve()
				})
				server.closeAllConnections()
			}),
	)
	return {
		setStatus: (id, status) => {
			const run = found(id)
			run.status = status
			changed(run)
		},
		setSession: (name, session) => {
			const connector = connectors.find((candidate) => candidate.name === name)
			if (connector === undefined) throw new Error(`The stand-in engine loaded no connector ${name}.`)
			connector.session = session
			for (const sessionListener of sessionListeners) sessionListener(name)
		},
		setBuilding: (underWay) => {
			building = underWay ? { since: new Date().toISOString() } : null
			for (const buildingListener of buildingListeners) buildingListener(undefined)
		},
		setCredential: async (name, value) => {
			const abortSignal = AbortSignal.timeout(stepTimeout.to('ms'))
			const gatewayHome = await openEngineGatewayHome(home, abortSignal, { keychain: false })
			await gatewayHome.credentials.set(name, value, abortSignal)
		},
		writeLog: (id, source, text, eventId) => {
			const at = new Date().toISOString()
			found(id).log.push(eventId === undefined ? { at, source, text } : { at, source, text, eventId })
		},
		setSignIns: (underWay) => {
			const targets = new Map([...signIns, ...underWay].map(({ connector, site }) => [signInKey({ connector, site }), { connector, site }]))
			signIns = underWay
			for (const target of targets.values()) {
				for (const signInListener of signInListeners) signInListener(target)
			}
		},
	}
}
