import { abortable } from '../abortable.mts'
import type { BackendLifetime } from '../backend-lifetime.mts'
import { keyedWorkQueue } from '../keyed-work-queue.mts'

/** Starts a build once the backend's build before it has settled, cleanup included. */
export type BuildTurn = (abortSignal: AbortSignal, build: () => Promise<void>) => Promise<void>

/** The one queue all of a backend's builds wait in. */
const buildsQueue = 'builds'

/**
 * A backend's builds, one at a time: a build starts by clearing what builds before it left behind,
 * so it must not start while another runs. A caller that stops waiting leaves at once, and its build
 * doesn't start; a build that started stops on its own signal.
 */
export function oneBuildAtATime(lifetime: BackendLifetime): BuildTurn {
	const queue = keyedWorkQueue(lifetime)
	return (abortSignal, build) => abortable(queue(buildsQueue, abortSignal, build), abortSignal)
}
