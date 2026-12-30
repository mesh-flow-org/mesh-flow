import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import {
	hostTool,
	keyFile,
	openCredentialStore,
	openGateway,
	SignInNeededError,
	storeProviderKey,
	tokensPerEndpoint,
	type Gateway,
	type GatewayOptions,
	type HostTool,
} from '@mesh-flow/gateway'
import type { ModelProviderDescription } from '@mesh-flow/protocol'
import { describe, expect, onTestFinished, test, vi } from 'vitest'
import { z } from 'zod'
import { agent } from '../src/agent/agent.mts'
import { gatewayClient, GatewayCallError } from '../src/gateway/gateway-client.mts'
import { definedHostTools, hostToolStub } from '../src/gateway/host-tool-stub.mts'
import { gatewayChannel } from './support/gateway-channel.mts'
import { npmRegistry } from './support/registries.mts'
import { runBody } from './support/run-body.mts'
import { callsTool, says, scriptedModel } from '@mesh-flow/test-support/scripted-model'
import { neverSettles, settlesWithin, temporaryDirectory } from '@mesh-flow/test-support'

const abortSignal = new AbortController().signal
const runId = 'run-1'
/** How long a stopped run may take to settle while a host tool never does. */
const promptly = duration.of('3s')
/** How long calls may take to get through the gateway, which hands out tokens one by one: long on a busy machine. */
const reachesGateway = { timeout: duration.of('10s').to('ms') }
/** How often the engine restarts, and answers a resumed run's sign-in, before the user signs in. */
const resumesBeforeSignIn = 2

const echoDefinition = {
	name: 'echo',
	description: 'Echoes the text',
	input: z.object({ text: z.string() }),
	output: z.object({ echoed: z.string() }),
	describe: ({ text }: { readonly text: string }) => `Echoed ${text}`,
	display: ({ text }: { readonly text: string }, { echoed }: { readonly echoed: string }) => ({ text, echoed }),
}
const neverDefinition = { name: 'never', input: z.object({}) }
const sessionDefinition = { name: 'cloudSession', input: z.object({}), output: z.object({ session: z.string() }) }
const siteSessionDefinition = { name: 'forgeSession', input: z.object({ site: z.string() }), output: z.object({ session: z.string() }) }

const echo = hostToolStub(echoDefinition)
const never = hostToolStub(neverDefinition)
const cloudSession = hostToolStub(sessionDefinition)
const forgeSession = hostToolStub(siteSessionDefinition)
/** A stub of a host tool the gateway doesn't have. */
const unlisted = hostToolStub({ name: 'unlisted', input: z.object({}) })

/** Whether the user signed in to `cloud`, for {@link cloudSession}, and how often it was called. */
const cloud = { signedIn: false, calls: 0 }
/**
 * The sites of `forge` the user signed in to, for {@link forgeSession}, how often it was called
 * per site, and the calls held back until a test lets them go on, by site.
 */
const forge = { signedInTo: [] as string[], calls: new Map<string, number>(), held: new Map<string, Promise<void>>() }

/** Started, and never settles until its call is stopped. */
const neverStarted = vi.fn<(abortSignal: AbortSignal) => void>()
const hostTools: readonly HostTool[] = [
	hostTool(echoDefinition, ({ text }) => Promise.resolve({ echoed: text })),
	hostTool(sessionDefinition, () => {
		cloud.calls++
		if (!cloud.signedIn) return Promise.reject(new SignInNeededError('cloud'))
		return Promise.resolve({ session: 'live' })
	}),
	hostTool(siteSessionDefinition, async ({ site }) => {
		forge.calls.set(site, (forge.calls.get(site) ?? 0) + 1)
		const held = forge.held.get(site)
		forge.held.delete(site)
		await held
		if (!forge.signedInTo.includes(site)) throw new SignInNeededError('forge', { site })
		return { session: site }
	}),
	hostTool(neverDefinition, (_input, context) => {
		neverStarted(context.abortSignal)
		return neverSettles()
	}),
]

/** A gateway in a fresh directory, and what the runtime's side needs to reach it. Records the endpoint of every call. */
async function withGateway({
	signIn,
	signInCancelled,
	resumes,
	providers = [],
	...options
}: {
	readonly fetch?: typeof fetch
	readonly toolLog?: NonNullable<GatewayOptions['toolLog']>
	/** The model providers the run's app declares. Default: none. */
	readonly providers?: readonly ModelProviderDescription[]
	readonly signIn?: (connector: string, site?: string) => Promise<void>
	/** How many sign-ins the engine answers as a resume first. */
	readonly resumes?: number
	readonly signInCancelled?: (connector: string) => void
} = {}) {
	onTestFinished(() => {
		neverStarted.mockClear()
		cloud.signedIn = false
		cloud.calls = 0
		forge.signedInTo = []
		forge.calls.clear()
		forge.held.clear()
	})
	const home = await temporaryDirectory()
	const credentials = openCredentialStore(path.join(home, 'credentials.json'), keyFile(path.join(home, 'store.key')))
	const opened = openGateway({ home, credentials, tools: hostTools, ...options })
	const calls: { readonly endpoint: string; readonly type: string }[] = []
	const gateway: Gateway = {
		...opened,
		accept(id, message, acceptAbortSignal) {
			calls.push({ endpoint: message.endpoint, type: message.call.type })
			return opened.accept(id, message, acceptAbortSignal)
		},
	}
	const grant = await gateway.openRun(runId, { tools: definedHostTools(), providers }, abortSignal)
	const client = (lifetime: AbortSignal) =>
		gatewayClient(
			gatewayChannel(gateway, runId, lifetime, {
				...(signIn === undefined ? {} : { signIn }),
				...(signInCancelled === undefined ? {} : { signInCancelled }),
				...(resumes === undefined ? {} : { resumes }),
			}),
			grant,
			'test',
			lifetime,
		)
	return { gateway, credentials, calls, client }
}

/** The address a fetch goes to. */
function addressOf(input: string | URL | Request): string {
	return input instanceof Request ? input.url : input.toString()
}

/** One streamed OpenAI Chat Completions chunk with `choice`, and `extra` fields beside the choices. */
function chatCompletionsChunk(choice: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
	const chunk = {
		id: 'chat-1',
		object: 'chat.completion.chunk',
		created: 0,
		model: 'team-model',
		choices: [{ index: 0, ...choice }],
		...extra,
	}
	return `data: ${JSON.stringify(chunk)}\n\n`
}

/** An OpenAI Chat Completions streamed answer that says `text`. */
function chatCompletionsStream(text: string): string {
	return [
		chatCompletionsChunk({ delta: { role: 'assistant', content: text }, finish_reason: null }),
		chatCompletionsChunk({ delta: {}, finish_reason: 'stop' }, { usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } }),
		'data: [DONE]\n\n',
	].join('')
}

/** An Anthropic streamed answer that says `text`. */
function anthropicStream(text: string): string {
	const events = [
		[
			'message_start',
			{
				type: 'message_start',
				message: {
					id: 'msg_1',
					type: 'message',
					role: 'assistant',
					model: 'claude-opus-5-5',
					content: [],
					stop_reason: null,
					usage: { input_tokens: 10, output_tokens: 1 },
				},
			},
		],
		['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
		['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
		['content_block_stop', { type: 'content_block_stop', index: 0 }],
		['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } }],
		['message_stop', { type: 'message_stop' }],
	] as const
	return events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('')
}

describe('gateway', () => {
	test('lists every host tool stub, for the app to take', () => {
		// Act
		const tools = definedHostTools()

		// Assert
		expect(tools).toEqual(['cloudSession', 'echo', 'forgeSession', 'never', 'unlisted'])
	})

	test('runs a host tool called from code on the run endpoint', async () => {
		// Arrange
		const { client, calls } = await withGateway()

		// Act
		const run = await runBody(() => echo({ text: 'hi' }), { gateway: client })

		// Assert
		expect(await run.result).toEqual({ echoed: 'hi' })
		expect(calls).toEqual([{ endpoint: 'run', type: 'tool' }])
	})

	test("titles a host tool's call and gives its data, for the run view", async () => {
		// Arrange
		const { client } = await withGateway()

		// Act
		const run = await runBody(() => echo({ text: 'hi' }), { gateway: client })
		await run.result

		// Assert
		const succeeded = run.channel.events.find((event) => event.type === 'tool-call-succeeded')
		expect(succeeded).toMatchObject({ title: 'Echoed hi', display: { text: 'hi', echoed: 'hi' } })
	})

	test("sends the run event of a host tool's call, which the lines it logs name", async () => {
		// Arrange
		const logged: (string | undefined)[] = []
		const { client } = await withGateway({
			toolLog: (_loggedRunId, _tool, _text, eventId) => {
				logged.push(eventId)
			},
		})

		// Act
		const run = await runBody(() => echo({ text: 'hi' }), { gateway: client })
		await run.result

		// Assert
		const called = run.channel.events.find((event) => event.type === 'tool-call')
		expect(called?.id).toBeDefined()
		expect(logged).toEqual([called?.id, called?.id])
	})

	test("rejects with the host's error when the host says no", async () => {
		// Arrange
		const { client } = await withGateway()

		// Act
		const run = await runBody(() => unlisted({}), { gateway: client })

		// Assert
		await expect(run.result).rejects.toThrow(GatewayCallError)
	})

	test("refuses a call the engine couldn't read, and sends nothing, so the run goes on", async () => {
		// Arrange
		const { client, calls } = await withGateway()
		const gateway = client(abortSignal)

		// Act
		const calling = gateway.call(gateway.run, { type: 'package', request: { registry: npmRegistry, path: 'left-pad' } }, abortSignal)

		// Assert
		await expect(calling).rejects.toThrow(GatewayCallError)
		expect(calls).toEqual([])
	})

	test('waits for one sign-in when host tools need one, and calls each of them again after it', async () => {
		// Arrange
		const signIn = vi.fn((_connector: string) => {
			cloud.signedIn = true
			return Promise.resolve()
		})
		const { client } = await withGateway({ signIn })

		// Act
		const run = await runBody(() => Promise.all([cloudSession({}), cloudSession({})]), { gateway: client })

		// Assert
		expect(await run.result).toEqual([{ session: 'live' }, { session: 'live' }])
		expect(signIn.mock.calls).toEqual([['cloud']])
		expect(cloud.calls).toBe(4)
	})

	test('waits for a separate sign-in to each site a host tool needs', async () => {
		// Arrange
		const signIn = vi.fn((_connector: string, site?: string) => {
			if (site !== undefined) forge.signedInTo.push(site)
			return Promise.resolve()
		})
		const { client } = await withGateway({ signIn })
		const sites = ['https://forge.example.com', 'https://forge.example.org']

		// Act
		const run = await runBody(() => Promise.all(sites.map((site) => forgeSession({ site }))), { gateway: client })

		// Assert
		expect(await run.result).toEqual(sites.map((site) => ({ session: site })))
		expect(signIn.mock.calls).toEqual(sites.map((site) => ['forge', site]))
	})

	test('waits for the sign-in a call needs, though one to another site was answered while it was on its way', async () => {
		// Arrange
		const [first, second] = ['https://forge.example.com', 'https://forge.example.org'] as const
		const signIn = vi.fn((_connector: string, site?: string) => {
			if (site !== undefined) forge.signedInTo.push(site)
			return Promise.resolve()
		})
		const { client } = await withGateway({ signIn })
		const { promise: secondHeld, resolve: letSecondGoOn } = Promise.withResolvers<undefined>()
		forge.held.set(second, secondHeld)

		// Act
		const run = await runBody(
			() =>
				Promise.all([
					forgeSession({ site: first }).then((session) => {
						letSecondGoOn(undefined)
						return session
					}),
					forgeSession({ site: second }),
				]),
			{ gateway: client },
		)

		// Assert
		expect(await run.result).toEqual([{ session: first }, { session: second }])
		expect(signIn.mock.calls).toEqual([
			['forge', first],
			['forge', second],
		])
		expect(forge.calls.get(second)).toBe(2)
	})

	test('fails a call whose host tool still asks for a sign-in after the user signed in', async () => {
		// Arrange
		const signIn = vi.fn((_connector: string) => Promise.resolve())
		const { client } = await withGateway({ signIn })

		// Act
		const run = await runBody(() => cloudSession({}), { gateway: client })

		// Assert
		await expect(run.result).rejects.toThrow(GatewayCallError)
		expect(signIn).toHaveBeenCalledTimes(2)
		expect(cloud.calls).toBe(3)
	})

	test('calls again after a resume answered its sign-in, without using up its sign-ins', async () => {
		// Arrange
		const signIn = vi.fn((_connector: string) => {
			cloud.signedIn = true
			return Promise.resolve()
		})
		const { client } = await withGateway({ signIn, resumes: resumesBeforeSignIn })

		// Act
		const run = await runBody(() => cloudSession({}), { gateway: client })

		// Assert
		expect(await run.result).toEqual({ session: 'live' })
		expect(signIn).toHaveBeenCalledOnce()
		expect(cloud.calls).toBe(resumesBeforeSignIn + 2)
	})

	test('cancels the sign-in once no call waits for it any more', async () => {
		// Arrange
		const signIn = vi.fn((_connector: string) => neverSettles())
		const signInCancelled = vi.fn<(connector: string) => void>()
		const { client } = await withGateway({ signIn, signInCancelled })
		const gateway = client(abortSignal)
		const caller = new AbortController()
		const calling = gateway.call(gateway.run, { type: 'tool', tool: 'cloudSession', input: {} }, caller.signal)
		calling.catch(() => undefined)
		await vi.waitFor(() => {
			expect(signIn).toHaveBeenCalled()
		}, reachesGateway)

		// Act
		caller.abort(new Error('The caller stopped.'))

		// Assert
		await expect(calling).rejects.toThrow('The caller stopped.')
		expect(signInCancelled.mock.calls).toEqual([['cloud']])
	})

	test('settles promptly when the run stops while it waits for a sign-in', async () => {
		// Arrange
		const signIn = vi.fn((_connector: string) => neverSettles())
		const { client } = await withGateway({ signIn })
		const run = await runBody(() => cloudSession({}), { gateway: client })
		await vi.waitFor(() => {
			expect(signIn).toHaveBeenCalled()
		}, reachesGateway)

		// Act
		run.controller.abort(new Error('stop'))
		const outcome = await settlesWithin(run.outcome, promptly)

		// Assert
		expect(outcome).toMatchObject({ status: 'failed' })
	})

	test("runs an agent's host tool on the loop's own endpoint, and closes it after the loop", async () => {
		// Arrange
		const { client, calls } = await withGateway()
		const model = scriptedModel([callsTool('echo', { text: 'from the agent' }), says('done')])
		const helper = agent({ model: model.id })

		// Act
		const run = await runBody(() => helper.loop`Echo with ${echo}.`, { models: model.models, gateway: client })
		await run.result

		// Assert
		expect(JSON.stringify(model.requests[1]?.messages)).toContain('from the agent')
		await vi.waitFor(() => {
			expect(calls.map((call) => call.type)).toEqual(['open', 'tool', 'close'])
		}, reachesGateway)
		expect(calls[1]?.endpoint).toMatch(/^loop-/)
	})

	test("runs a model through the gateway with the provider's key, and counts what it used", async () => {
		// Arrange
		const sent = vi.fn<typeof fetch>(() =>
			Promise.resolve(new Response(anthropicStream('Paris'), { headers: { 'content-type': 'text/event-stream' } })),
		)
		const { client, credentials, gateway } = await withGateway({ fetch: sent, providers: [{ name: 'work', kind: 'anthropic' }] })
		await storeProviderKey(credentials, { name: 'work', kind: 'anthropic' }, 'sk-real', abortSignal)
		const helper = agent({ model: 'claude-opus-5-5' })

		// Act
		const run = await runBody(() => helper.loop`What is the capital of France?`, { gateway: client })

		// Assert
		expect(await run.result).toBe('Paris')
		const [, init] = sent.mock.calls[0] ?? []
		expect(init?.headers).toMatchObject({ 'x-api-key': 'sk-real' })
		expect(await gateway.usage(runId, abortSignal)).toMatchObject({ 'claude-opus-5-5': { requests: 1, inputTokens: 10, outputTokens: 4 } })
	})

	test('runs a model a compatible server lists, at its base URL with its key', async () => {
		// Arrange
		// The server lists its models first, when the loop picks one, then answers the model call.
		const sent = vi
			.fn<typeof fetch>(() =>
				Promise.resolve(new Response(chatCompletionsStream('Paris'), { headers: { 'content-type': 'text/event-stream' } })),
			)
			.mockResolvedValueOnce(Response.json({ data: [{ id: 'team-model' }] }))
		const litellm = { name: 'team-litellm', kind: 'openai-compatible', baseUrl: 'https://litellm.example.com/v1' }
		const { client, credentials, gateway } = await withGateway({ fetch: sent, providers: [litellm] })
		await storeProviderKey(credentials, litellm, 'sk-litellm', abortSignal)
		const helper = agent({ model: 'team-model' })

		// Act
		const run = await runBody(() => helper.loop`What is the capital of France?`, { gateway: client })

		// Assert
		expect(await run.result).toBe('Paris')
		const [url, init] = sent.mock.calls[1] ?? []
		expect(url).toEqual(new URL('https://litellm.example.com/v1/chat/completions'))
		expect(init?.headers).toMatchObject({ authorization: 'Bearer sk-litellm' })
		expect(await gateway.usage(runId, abortSignal)).toMatchObject({ 'team-model': { requests: 1, inputTokens: 10, outputTokens: 4 } })
	})

	test('runs two agents on different models of one compatible server in a run', async () => {
		// Arrange
		const sent = vi.fn<typeof fetch>((input) =>
			Promise.resolve(
				addressOf(input).endsWith('/models')
					? Response.json({ data: [{ id: 'team-model' }, { id: 'team-thinker' }] })
					: new Response(chatCompletionsStream('Paris'), { headers: { 'content-type': 'text/event-stream' } }),
			),
		)
		const litellm = { name: 'team-litellm', kind: 'openai-compatible', baseUrl: 'https://litellm.example.com/v1' }
		const { client, credentials, gateway } = await withGateway({ fetch: sent, providers: [litellm] })
		await storeProviderKey(credentials, litellm, 'sk-litellm', abortSignal)
		const helper = agent({ model: 'team-model' })
		const thinker = agent({ model: 'team-thinker' })

		// Act
		const run = await runBody(
			async () => [await helper.loop`What is the capital of France?`, await thinker.loop`And of the Netherlands?`],
			{ gateway: client },
		)

		// Assert
		expect(await run.result).toEqual(['Paris', 'Paris'])
		expect(await gateway.usage(runId, abortSignal)).toMatchObject({ 'team-model': { requests: 1 }, 'team-thinker': { requests: 1 } })
	})

	test('runs an agent on its next model when no provider with a key offers its first', async () => {
		// Arrange
		const sent = vi.fn<typeof fetch>(() =>
			Promise.resolve(new Response(anthropicStream('Paris'), { headers: { 'content-type': 'text/event-stream' } })),
		)
		const providers = [
			{ name: 'openai', kind: 'openai' },
			{ name: 'work', kind: 'anthropic' },
		]
		const { client, credentials, gateway } = await withGateway({ fetch: sent, providers })
		await storeProviderKey(credentials, { name: 'work', kind: 'anthropic' }, 'sk-real', abortSignal)
		const helper = agent({ model: ['gpt-4o', 'claude-opus-5-5'] })

		// Act
		const run = await runBody(() => helper.loop`What is the capital of France?`, { gateway: client })

		// Assert
		expect(await run.result).toBe('Paris')
		expect(await gateway.usage(runId, abortSignal)).toMatchObject({ 'claude-opus-5-5': { requests: 1 } })
	})

	test('settles promptly when the run stops while a host tool never settles, and stops the tool', async () => {
		// Arrange
		const { client } = await withGateway()
		const run = await runBody(() => never({}), { gateway: client })
		await vi.waitFor(() => {
			expect(neverStarted).toHaveBeenCalled()
		}, reachesGateway)

		// Act
		run.controller.abort(new Error('stop'))
		const outcome = await settlesWithin(run.outcome, promptly)

		// Assert
		expect(outcome).toMatchObject({ status: 'failed' })
		expect(neverStarted.mock.calls[0]?.[0].aborted).toBe(true)
	})

	test('settles promptly when the run stops while calls wait for a token, every token held by a call that never settles', async () => {
		// Arrange
		const { client } = await withGateway()
		const callsAtOnce = tokensPerEndpoint + 2
		const run = await runBody(() => Promise.all(Array.from({ length: callsAtOnce }, () => never({}))), { gateway: client })
		await vi.waitFor(() => {
			expect(neverStarted).toHaveBeenCalledTimes(tokensPerEndpoint)
		}, reachesGateway)

		// Act
		run.controller.abort(new Error('stop'))
		const outcome = await settlesWithin(run.outcome, promptly)

		// Assert
		expect(outcome).toMatchObject({ status: 'failed' })
	})
})
