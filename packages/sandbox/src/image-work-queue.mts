import type { BackendLifetime } from './backend-lifetime.mts'

/** Runs work on one image after what was asked for on it before. */
export type ImageWork = <Result>(image: string, abortSignal: AbortSignal, work: () => Promise<Result>) => Promise<Result>

/**
 * A queue for each image, so an import, a removal and a create from it never overlap. Work is kept
 * for the backend's close, and runs after `before` as well, such as a sweep of what a crash left.
 * Work whose caller has stopped waiting by its turn doesn't start; once started, only close stops it.
 */
export function imageWorkQueue(lifetime: BackendLifetime, before: () => Promise<void> = () => Promise.resolve()): ImageWork {
	const lastWork = new Map<string, Promise<unknown>>()
	return (image, abortSignal, work) => {
		const previous = lastWork.get(image) ?? Promise.resolve()
		const queued = lifetime.keep(
			previous
				.catch(() => undefined)
				.then(before)
				.then(() => {
					abortSignal.throwIfAborted()
					return work()
				}),
		)
		lastWork.set(image, queued)
		const forget = () => {
			if (lastWork.get(image) === queued) lastWork.delete(image)
		}
		queued.then(forget, forget)
		return queued
	}
}
