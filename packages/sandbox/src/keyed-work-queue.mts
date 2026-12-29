import type { BackendLifetime } from './backend-lifetime.mts'

/** Runs work under a key, such as an image's name, after what was asked for under it before. */
export type KeyedWork = <Result>(key: string, abortSignal: AbortSignal, work: () => Promise<Result>) => Promise<Result>

/**
 * A queue for each key, so work under one never overlaps, such as an import and a removal of one
 * image. Work is kept for the backend's close, and runs after `before` as well, such as a sweep of
 * what a crash left.
 * Work whose caller has stopped waiting by its turn doesn't start; once started, only close stops it.
 */
export function keyedWorkQueue(lifetime: BackendLifetime, before: () => Promise<void> = () => Promise.resolve()): KeyedWork {
	const lastWork = new Map<string, Promise<unknown>>()
	return (key, abortSignal, work) => {
		const previous = lastWork.get(key) ?? Promise.resolve()
		const queued = lifetime.keep(
			previous
				.catch(() => undefined)
				.then(before)
				.then(() => {
					abortSignal.throwIfAborted()
					return work()
				}),
		)
		lastWork.set(key, queued)
		const forget = () => {
			if (lastWork.get(key) === queued) lastWork.delete(key)
		}
		queued.then(forget, forget)
		return queued
	}
}
