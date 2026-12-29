import { stat } from 'node:fs/promises'
import { Transform } from 'node:stream'
import { duration } from '@mesh-flow/duration'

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

/** Hears how far the tasks of a build have come. */
export type ProgressListener = (progress: Progress) => void

/** A listener that hears nothing, for a caller that shows no progress. */
export const noProgress: ProgressListener = () => undefined

/** How often {@link followFileGrowth} looks at the file's size. */
const lookEvery = duration.of('500ms')

/** What {@link followFileGrowth} follows. */
export interface FileGrowth<Result> {
	/** The file the work writes. Until it's there, nothing is done yet. */
	readonly file: string
	readonly task: string
	readonly totalBytes?: number
	/** The work that writes the file. */
	readonly work: Promise<Result>
	readonly progress: ProgressListener
	/** Stops following: the task failed, also when its work doesn't stop. */
	readonly abortSignal: AbortSignal
}

/**
 * Reports `task` as `file` grows, for work that writes the file without saying how far it is, such
 * as `tar`: its size now and then, and its size once the work is done, or that it failed. Resolves
 * and rejects as the work does, and rejects at once on an abort.
 */
export async function followFileGrowth<Result>(growth: FileGrowth<Result>): Promise<Result> {
	const { file, task, progress, abortSignal } = growth
	const totalBytes = growth.totalBytes === undefined ? {} : { totalBytes: growth.totalBytes }
	const sizeNow = () =>
		stat(file).then(
			({ size }) => size,
			() => 0,
		)
	progress({ task, doneBytes: 0, ...totalBytes, state: 'running' })
	let looking = Promise.resolve()
	const looker = setInterval(() => {
		looking = looking.then(async () => {
			progress({ task, doneBytes: await sizeNow(), ...totalBytes, state: 'running' })
		})
	}, lookEvery.to('ms'))
	const ended = async (state: ProgressState) => {
		clearInterval(looker)
		await looking
		progress({ task, doneBytes: await sizeNow(), state })
	}
	const result = await settledOrAborted(growth.work, abortSignal).catch(async (error: unknown) => {
		await ended('failed')
		throw error
	})
	await ended('done')
	return result
}

/** What {@link countedBytes} reports. */
export interface CountedBytes {
	readonly task: string
	readonly totalBytes?: number
	readonly progress: ProgressListener
}

/** How long {@link countedBytes} waits between two updates: a stream has many chunks a second. */
const reportEvery = duration.of('200ms')

/**
 * A stream that passes on what flows through it and reports `task` as it does: for a `pipeline`
 * that reads or copies a file. It reports the task as done once the stream ends, and as failed when
 * the pipeline stops before that.
 */
export function countedBytes(counted: CountedBytes): Transform {
	const { task, progress } = counted
	const totalBytes = counted.totalBytes === undefined ? {} : { totalBytes: counted.totalBytes }
	let doneBytes = 0
	let nextReport = new Date(0)
	let ended = false
	progress({ task, doneBytes, ...totalBytes, state: 'running' })
	return new Transform({
		transform(chunk: Buffer, _encoding, callback) {
			doneBytes += chunk.length
			const now = new Date()
			if (now >= nextReport) {
				nextReport = reportEvery.after(now)
				progress({ task, doneBytes, ...totalBytes, state: 'running' })
			}
			callback(null, chunk)
		},
		flush(callback) {
			ended = true
			progress({ task, doneBytes, state: 'done' })
			callback()
		},
		destroy(error, callback) {
			if (!ended) progress({ task, doneBytes, state: 'failed' })
			ended = true
			callback(error)
		},
	})
}

/** What {@link followTask} follows. */
export interface FollowedTask<Result> {
	readonly task: string
	readonly work: Promise<Result>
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
	const result = await settledOrAborted(work, abortSignal).catch((error: unknown) => {
		progress({ task, doneBytes: 0, state: 'failed' })
		throw error
	})
	progress({ task, doneBytes: 0, state: 'done' })
	return result
}

/**
 * `work` as it settles, or the abort's reason once `abortSignal` aborts first. The work is listened
 * to either way, so its own rejection after an abort isn't left unhandled.
 */
async function settledOrAborted<Result>(work: Promise<Result>, abortSignal: AbortSignal): Promise<Result> {
	return new Promise<Result>((resolve, reject) => {
		const onAbort = () => {
			reject(abortSignal.reason)
		}
		work.then(resolve, reject).finally(() => {
			abortSignal.removeEventListener('abort', onAbort)
		})
		if (abortSignal.aborted) onAbort()
		else abortSignal.addEventListener('abort', onAbort, { once: true })
	})
}
