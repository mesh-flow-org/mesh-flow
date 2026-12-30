/** `work`, or the reason `abortSignal` aborts with, whichever comes first. `work` goes on either way. */
export function untilAborted<Result>(work: Promise<Result>, abortSignal: AbortSignal): Promise<Result> {
	if (abortSignal.aborted) return Promise.reject(abortSignal.reason)
	const { promise: aborted, reject } = Promise.withResolvers<never>()
	const onAbort = () => {
		reject(abortSignal.reason)
	}
	abortSignal.addEventListener('abort', onAbort, { once: true })
	return Promise.race([work, aborted]).finally(() => {
		abortSignal.removeEventListener('abort', onAbort)
	})
}
