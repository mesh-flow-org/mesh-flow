import type { Progress, ProgressListener } from './progress.mts'
import { untilAborted } from './until-aborted.mts'

/** What {@link followTask} follows. */
export interface FollowedTask<Result> extends Pick<Progress, 'task'> {
	/** The work the task does. */
	readonly work: Promise<Result>
	/** Hears the task's updates. */
	readonly progress: ProgressListener
	/** Stops following: the task failed, also when its work doesn't stop. */
	readonly abortSignal: AbortSignal
}

/**
 * Reports `task` as it starts and once its work is done, for work that can't say how far it is,
 * such as a backend's import: a renderer still shows how long it has been going. Resolves and
 * rejects as the work does, and rejects at once on an abort.
 */
export async function followTask<Result>({ task, work, progress, abortSignal }: FollowedTask<Result>): Promise<Result> {
	progress({ task, doneBytes: 0, state: 'running' })
	const result = await untilAborted(work, abortSignal).catch((error: unknown) => {
		progress({ task, doneBytes: 0, state: 'failed' })
		throw error
	})
	progress({ task, doneBytes: 0, state: 'done' })
	return result
}
