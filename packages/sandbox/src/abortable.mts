/**
 * Settles with `work`, or rejects with the signal's reason as soon as `abortSignal` aborts.
 *
 * For SDK calls that take no signal: the work itself can't be stopped and keeps going. When it
 * finishes after the abort, its value goes to `discard`, so a sandbox that was created too late
 * can still be removed instead of leaking.
 */
export function abortable<Result>(
	work: Promise<Result>,
	abortSignal: AbortSignal,
	discard?: (late: Result) => Promise<unknown>,
): Promise<Result> {
	return new Promise<Result>((resolve, reject) => {
		const onAbort = () => {
			reject(abortReason(abortSignal))
			work
				.then(
					(late) => discard?.(late),
					() => undefined,
				)
				.catch(() => undefined)
		}
		if (abortSignal.aborted) {
			onAbort()
			return
		}
		abortSignal.addEventListener('abort', onAbort, { once: true })
		work.then(
			(value) => {
				abortSignal.removeEventListener('abort', onAbort)
				resolve(value)
			},
			(error: unknown) => {
				abortSignal.removeEventListener('abort', onAbort)
				reject(error)
			},
		)
	})
}

/** The reason an aborted signal carries, which is always set, as an `Error` to reject with. */
function abortReason(abortSignal: AbortSignal): Error {
	const reason: unknown = abortSignal.reason
	return reason instanceof Error ? reason : new Error(String(reason))
}
