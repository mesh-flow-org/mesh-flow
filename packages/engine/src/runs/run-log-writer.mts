import type { RunEventId } from '@mesh-flow/protocol'
import { RunId } from './run-id.mts'
import type { RunStore } from './run-store.mts'

/** What a line of a run's log says, before it is stamped: who wrote it, what, and for a host tool's line, the call's run event. */
export interface RunLogEntry {
	readonly source: string
	readonly text: string
	readonly eventId?: RunEventId | undefined
}

/** Writes a line to a run's log: see {@link runLogWriter}. */
export type WriteRunLog = (runId: string, entry: RunLogEntry) => void

/**
 * Writes lines to the runs' logs in `store`, each stamped with `now`. A line is a note for someone
 * watching, so writing one never holds up or fails the work it's about: a line that can't be
 * written, or that names no run, is dropped.
 *
 * ```ts
 * const writeLog = runLogWriter(store)
 * writeLog(id, { source: 'engine', text: 'Making the sandbox.' })
 * writeLog(id, { source: 'gitlabClone', text: 'Receiving objects: 53%', eventId: '1-12' })
 * ```
 */
export function runLogWriter(store: RunStore, now: () => Date = () => new Date()): WriteRunLog {
	return (runId, { source, text, eventId }) => {
		const id = RunId.safeParse(runId)
		if (!id.success) return
		const at = now().toISOString()
		void store.appendLog(id.data, [eventId === undefined ? { at, source, text } : { at, source, text, eventId }]).catch(() => undefined)
	}
}
