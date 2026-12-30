import path from 'node:path'
import { definedHostTools, definedSites, gatewayClient, runWorkflow, workflow, type RunChannel, type RunOutcome } from '@mesh-flow/core'
import type { Gateway } from '@mesh-flow/gateway'
import type { Answer, RuntimeMessage } from '@mesh-flow/protocol'
import { temporaryDirectory } from '@mesh-flow/test-support'
import { onTestFinished } from 'vitest'
import { gatewayChannel, type TestSignIn } from '../gateway/gateway-channel.mts'

/** A run of `body` as a workflow on `gateway`, in a workspace of its own. */
export interface TestRun<Result> {
	/** The id the gateway knows the run by, which the connector signs its posts with. */
	readonly runId: string
	readonly workspace: string
	readonly messages: readonly RuntimeMessage[]
	/** The wake requests the run sent, which the channel answers right away. */
	readonly wakes: number
	readonly controller: AbortController
	readonly outcome: Promise<RunOutcome>
	/** What the body returned, or why it threw. */
	readonly result: Promise<Result>
}

/** How a test run answers what it asks a person. */
export interface TestRunOptions {
	/** The answers to the run's `input` requests, in the order it asks; a request past them stays unanswered. */
	readonly inputs?: readonly unknown[]
	/** Called as the run asks its `index`th `input`, before the answer goes back: a change a person makes while they answer. */
	readonly onInput?: (index: number) => void
	/** Signs the user in when a host tool needs it, as the engine does. Default: a sign-in is never answered. */
	readonly signIn?: TestSignIn
}

/** Whether the run asked a person for input. */
export function askedForInput(messages: readonly RuntimeMessage[]): boolean {
	return messages.some((message) => message.type === 'request' && message.request.kind === 'input')
}

/**
 * Runs `body` as a workflow with its host tools on `gateway`, reaching the connector sites its
 * modules declared, on a channel that answers every wake at once, so a polling loop runs on, and
 * every `input` request with the next of `inputs`. The run is stopped when the test ends.
 */
export async function runOnGateway<Result>(
	gateway: Gateway,
	body: (context: { abortSignal: AbortSignal }) => Promise<Result>,
	{ inputs = [], onInput, signIn }: TestRunOptions = {},
): Promise<TestRun<Result>> {
	const inputQueue = [...inputs]
	let asked = 0
	const workspace = path.join(await temporaryDirectory(), 'workspace')
	const controller = new AbortController()
	onTestFinished(() => {
		controller.abort(new Error('The test finished.'))
	})
	const messages: RuntimeMessage[] = []
	const answers = new Map<string, PromiseWithResolvers<Answer>>()
	const slot = (id: string) => {
		const known = answers.get(id)
		if (known !== undefined) return known
		const created = Promise.withResolvers<Answer>()
		answers.set(id, created)
		return created
	}
	let wakes = 0
	const channel: RunChannel = {
		send(message) {
			messages.push(message)
			if (message.type === 'request' && message.request.kind === 'wake') {
				wakes++
				slot(message.request.id).resolve({})
			}
			if (message.type === 'request' && message.request.kind === 'input') {
				onInput?.(asked++)
				if (inputQueue.length > 0) slot(message.request.id).resolve({ value: inputQueue.shift() })
			}
		},
		answer(requestId, abortSignal) {
			return new Promise((resolve, reject) => {
				abortSignal.addEventListener('abort', () => {
					reject(abortSignal.reason)
				})
				slot(requestId).promise.then(resolve, reject)
			})
		},
	}
	const runId = `run-${String(Date.now())}`
	const grant = await gateway.openRun(runId, { tools: definedHostTools(), sites: definedSites() }, controller.signal)
	const { promise: result, resolve, reject } = Promise.withResolvers<Result>()
	result.catch(() => undefined)
	const definition = workflow('test', async ({ abortSignal }) => {
		try {
			resolve(await body({ abortSignal }))
		} catch (error) {
			reject(error)
			throw error
		}
	})
	const outcome = runWorkflow(definition, {
		channel,
		abortSignal: controller.signal,
		workspace,
		gateway: gatewayClient(gatewayChannel(gateway, runId, controller.signal, signIn), grant, 'test', controller.signal),
	})
	outcome
		.then((ended) => {
			if (ended.status === 'failed') reject(ended.error)
		})
		.catch(() => undefined)
	return {
		runId,
		workspace,
		messages,
		get wakes() {
			return wakes
		},
		controller,
		outcome,
		result,
	}
}
