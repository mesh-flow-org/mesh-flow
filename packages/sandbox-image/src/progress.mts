/**
 * How far a long task has come, such as packing an image: a renderer shows it as a bar in a
 * terminal, or as a line now and then where nothing can be redrawn, such as in CI.
 */
export interface Progress {
	/** What the task does, as a sentence without its full stop, such as `'Packing the root filesystem'`: the same in every update of the task. */
	readonly task: string
	/** How many bytes it did so far. */
	readonly doneBytes: number
	/** How many bytes it does in all, when that's known. It can be an estimate, which `doneBytes` passes. */
	readonly totalBytes?: number
	/** Whether the task still runs, or how it ended: the update it ended with is its last. */
	readonly state: ProgressState
}

/** Whether a task still runs (`running`), or how it ended: its work was `done`, or it `failed` or was stopped. */
export type ProgressState = 'running' | 'done' | 'failed'

/** Hears how far the tasks of a build have come, an update at a time. */
export type ProgressListener = (update: Progress) => void

/** A listener that hears nothing, for a caller that shows no progress. */
export const noProgress: ProgressListener = () => undefined
