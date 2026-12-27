import type { Answer } from './api.mts'

/** A read that callers asking at the same time share, and a way to make the next one read afresh. */
export interface SharedRead<Value> {
	/**
	 * Answers what the read answers, sharing a read that's under way. Aborting `abortSignal`
	 * answers this caller at once; the read itself stops once every caller waiting on it aborted,
	 * and the next caller starts a read of its own.
	 */
	readonly read: (abortSignal: AbortSignal) => Promise<Answer<Value>>
	/** Makes the next caller start a read of its own, such as after a change a read under way may miss. */
	readonly forget: () => void
}

/** What a caller that aborted is answered. */
const abortedAnswer = { ok: false, error: 'Aborted.' } as const

/** A read under way, and how many callers still wait on it. */
interface ReadUnderWay<Value> {
	readonly answer: Promise<Answer<Value>>
	readonly stopping: AbortController
	waiting: number
}

/**
 * Shares `readOnce` between callers that ask while it's under way, such as the parts of a page
 * that all show what the app still needs, so a refresh of each sends one request.
 *
 * ```ts
 * const missing = sharedRead((abortSignal) => read(missingPath, z.array(MissingSetting), abortSignal))
 * const [here, counts] = await Promise.all([missing.read(abortSignal), missing.read(abortSignal)])
 * ```
 */
export function sharedRead<Value>(readOnce: (abortSignal: AbortSignal) => Promise<Answer<Value>>): SharedRead<Value> {
	let underWay: ReadUnderWay<Value> | undefined
	const start = (): ReadUnderWay<Value> => {
		const stopping = new AbortController()
		const started: ReadUnderWay<Value> = {
			answer: readOnce(stopping.signal).finally(() => {
				if (underWay === started) underWay = undefined
			}),
			stopping,
			waiting: 0,
		}
		underWay = started
		return started
	}
	return {
		read: async (abortSignal) => {
			if (abortSignal.aborted) return abortedAnswer
			const shared = underWay ?? start()
			shared.waiting += 1
			const { promise: aborted, resolve } = Promise.withResolvers<typeof abortedAnswer>()
			const caller = { hasLeft: false }
			const leave = () => {
				caller.hasLeft = true
				shared.waiting -= 1
				if (shared.waiting === 0) {
					// A stopped read answers nobody: the next caller starts a read of its own.
					if (underWay === shared) underWay = undefined
					shared.stopping.abort()
				}
				resolve(abortedAnswer)
			}
			abortSignal.addEventListener('abort', leave, { once: true })
			const answer = await Promise.race([shared.answer, aborted])
			abortSignal.removeEventListener('abort', leave)
			// A caller that left counted itself out already.
			if (!caller.hasLeft) shared.waiting -= 1
			return answer
		},
		forget: () => {
			underWay = undefined
		},
	}
}
