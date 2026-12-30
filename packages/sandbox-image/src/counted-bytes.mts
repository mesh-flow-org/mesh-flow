import { Transform } from 'node:stream'
import { duration } from '@mesh-flow/duration'
import type { Progress, ProgressListener } from './progress.mts'

/** What {@link countedBytes} reports. */
export interface CountedBytes extends Pick<Progress, 'task' | 'totalBytes'> {
	/** Hears the task's updates. */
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
	let reported = false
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
			reported = true
			progress({ task, doneBytes, state: 'done' })
			callback()
		},
		destroy(error, callback) {
			if (!reported) progress({ task, doneBytes, state: 'failed' })
			reported = true
			callback(error)
		},
	})
}
