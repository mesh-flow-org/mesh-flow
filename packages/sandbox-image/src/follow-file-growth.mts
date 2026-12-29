import { stat } from 'node:fs/promises'
import { duration } from '@mesh-flow/duration'
import type { Progress, ProgressListener, ProgressState } from './progress.mts'
import { untilAborted } from './until-aborted.mts'

/** How often {@link followFileGrowth} looks at the file's size. */
const lookEvery = duration.of('500ms')

/** What {@link followFileGrowth} follows. */
export interface FileGrowth<Result> extends Pick<Progress, 'task' | 'totalBytes'> {
	/** The file the work writes. Until it's there, nothing is done yet. */
	readonly file: string
	/** The work that writes the file. */
	readonly work: Promise<Result>
	/** Hears the task's updates. */
	readonly progress: ProgressListener
	/** Stops following: the task failed, also when its work doesn't stop. */
	readonly abortSignal: AbortSignal
}

/**
 * Reports `task` as `file` grows, for work that writes the file without saying how far it is, such
 * as `tar`: its size now and then, and its size once the work is done, or that it failed. Resolves
 * and rejects as the work does, and rejects at once on an abort, without looking at the file again.
 */
export async function followFileGrowth<Result>(growth: FileGrowth<Result>): Promise<Result> {
	const { file, task, progress, abortSignal } = growth
	const totalBytes = growth.totalBytes === undefined ? {} : { totalBytes: growth.totalBytes }
	let doneBytes = 0
	const look = async () => {
		doneBytes = await stat(file).then(
			({ size }) => size,
			() => doneBytes,
		)
	}
	// Once the task is reported as ended, a look still under way, as after an abort, reports nothing.
	let ended = false
	progress({ task, doneBytes, ...totalBytes, state: 'running' })
	let looking = Promise.resolve()
	const looker = setInterval(() => {
		looking = looking.then(async () => {
			if (ended) return
			await look()
			if (!ended) progress({ task, doneBytes, ...totalBytes, state: 'running' })
		})
	}, lookEvery.to('ms'))
	const reportEnd = async (state: ProgressState) => {
		clearInterval(looker)
		// After an abort, a look still under way on a stuck mount mustn't hold the stop up.
		if (!abortSignal.aborted) {
			await looking
			await look()
		}
		ended = true
		progress({ task, doneBytes, state })
	}
	const result = await untilAborted(growth.work, abortSignal).catch(async (error: unknown) => {
		await reportEnd('failed')
		throw error
	})
	await reportEnd('done')
	return result
}
