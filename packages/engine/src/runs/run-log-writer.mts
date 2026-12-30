import { RunId } from './run-id.mts'
import type { RunStore } from './run-store.mts'

/** Writes a line to a run's log: see {@link runLogWriter}. */
export type WriteRunLog = (runId: string, source: string, text: string, event?: string) => void

/**
 * Writes lines to the runs' logs in `store`, each stamped with `now`. A line is a note for someone
 * watching, so writing one never holds up or fails the work it's about: a line that can't be
 * written, or that names no run, is dropped.
 *
 * ```ts
 * const writeLog = runLogWriter(store)
 * writeLog(id, 'engine', 'Making the sandbox.')
 * writeLog(id, 'gitlabClone', 'Receiving objects: 53%', 'attempt-12')
 * ```
 */
export function runLogWriter(store: RunStore, now: () => Date = () => new Date()): WriteRunLog {
	return (runId, source, text, event) => {
		const id = RunId.safeParse(runId)
		if (!id.success) return
		const at = now().toISOString()
		void store.appendLog(id.data, [event === undefined ? { at, source, text } : { at, source, text, event }]).catch(() => undefined)
	}
}
