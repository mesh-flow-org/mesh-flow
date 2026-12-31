import type { RunChannel } from '@mesh-flow/core'

/** A run channel that keeps nothing and answers no request, for a run that asks no person anything: a request waits until the run stops. */
export const silentChannel: RunChannel = {
	send: () => undefined,
	answer: (_requestId, abortSignal) =>
		new Promise((_resolve, reject) => {
			abortSignal.addEventListener('abort', () => {
				reject(abortSignal.reason)
			})
		}),
}
