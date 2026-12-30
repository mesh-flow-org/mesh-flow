import { read, type Answer } from '../_shared/api.mts'
import { RunLogAnswer, runPath, type RunLogLine } from '../_shared/runs.mts'

/** Reads a run's log on from where the last read ended: see {@link runLogReader}. */
export type ReadRunLog = () => Promise<Answer<readonly RunLogLine[]>>

/**
 * Reads the log of run `id` a bit at a time: each read answers the lines written since the last,
 * asking page after page until it has the newest line. A read that fails answers the error, and
 * the next one asks from the same line again.
 */
export function runLogReader(id: string, abortSignal: AbortSignal): ReadRunLog {
	let cursor = 0
	return async () => {
		const lines: RunLogLine[] = []
		let next = cursor
		let more = false
		do {
			const answer = await read(`${runPath(id)}/log?after=${String(next)}`, RunLogAnswer, abortSignal)
			// The pages read so far are read again next time, so none of their lines go missing.
			if (!answer.ok) return answer
			next = answer.value.cursor
			more = answer.value.more
			lines.push(...answer.value.lines)
		} while (more && !abortSignal.aborted)
		cursor = next
		return { ok: true, value: lines }
	}
}
