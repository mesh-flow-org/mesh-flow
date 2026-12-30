import type { GatewayChannel } from '@mesh-flow/core'
import type { Gateway } from '@mesh-flow/gateway'
import type { Answer, CallMessage, SignInTarget } from '@mesh-flow/protocol'

/** Signs the user in to `target`, as the engine does for a run's `login` request: the request is answered once it resolves. */
export type TestSignIn = (target: SignInTarget, abortSignal: AbortSignal) => Promise<void>

/**
 * A channel straight to a gateway in this process, as the engine would carry the calls: each call
 * is accepted, answered and settled, a cancel stops the call it names, and a `login` is answered
 * once `signIn` signed in. Without `signIn`, a login is never answered.
 */
export function gatewayChannel(gateway: Gateway, runId: string, lifetime: AbortSignal, signIn?: TestSignIn): GatewayChannel {
	const answers = new Map<string, PromiseWithResolvers<Answer>>()
	const running = new Map<string, AbortController>()
	const slot = (id: string) => {
		const known = answers.get(id)
		if (known !== undefined) return known
		const created = Promise.withResolvers<Answer>()
		created.promise.catch(() => undefined)
		answers.set(id, created)
		return created
	}
	const answerCall = async (message: CallMessage) => {
		const stop = new AbortController()
		running.set(message.id, stop)
		const accepted = await gateway.accept(runId, message, lifetime)
		const { answer } = await accepted.answer(AbortSignal.any([stop.signal, lifetime]))
		await gateway.settle(runId, message.id, lifetime)
		running.delete(message.id)
		slot(message.id).resolve({ value: answer })
	}
	return {
		staged(name) {
			throw new Error(`These tests fetch no packages, so nothing is staged as ${name}.`)
		},
		send(message) {
			if (message.type === 'cancel') running.get(message.id)?.abort(new Error('The runtime cancelled the call.'))
			if (message.type === 'request' && message.request.kind === 'login' && signIn !== undefined) {
				const { id, connector, site } = message.request
				signIn({ connector, site }, lifetime).then(
					() => {
						slot(id).resolve({})
					},
					(error: unknown) => {
						slot(id).reject(error)
					},
				)
			}
			if (message.type !== 'call') return
			answerCall(message).catch((error: unknown) => {
				slot(message.id).reject(error)
			})
		},
		take(requestId, abortSignal) {
			const { promise } = slot(requestId)
			return new Promise((resolve, reject) => {
				abortSignal.addEventListener('abort', () => {
					reject(abortSignal.reason)
				})
				promise.then(
					(taken) => {
						answers.delete(requestId)
						resolve(taken)
					},
					(error: unknown) => {
						reject(error instanceof Error ? error : new Error(String(error)))
					},
				)
			})
		},
	}
}
