import { RunId } from './run-id.mts'
import type { RunStore } from './run-store.mts'

/** Writes a line to a run's log: see {@link runLogWriter}. */
export type WriteRunLog = (run: string, source: string, text: string) => void

/**
 * Writes lines to the runs' logs in `store`, each stamped with `now`. A line is a note for someone
 * watching, so writing one never holds up or fails the work it's about: a line that can't be
 * written, or that names no run, is dropped.
 *
 * ```ts
 * const writeLog = runLogWriter(store)
 * writeLog(id, 'engine', 'Making the sandbox.')
 * ```
 */
export function runLogWriter(store: RunStore, now: () => Date = () => new Date()): WriteRunLog {
	return (run, source, text) => {
		const id = RunId.safeParse(run)
		if (!id.success) return
		void store.appendLog(id.data, [{ at: now().toISOString(), source, text }]).catch(() => undefined)
	}
}
