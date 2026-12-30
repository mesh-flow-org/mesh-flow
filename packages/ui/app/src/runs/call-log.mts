import type { RunLogLine } from '../_shared/runs.mts'

/**
 * The newest line each host tool's call wrote to the run's log, by the run event of the call, so
 * the call's bar can show what it is doing while it runs, such as git's progress on a clone.
 */
export interface CallLog {
	/** The newest line the call of run event `eventId` wrote, if it wrote one. */
	readonly latest: (eventId: string) => RunLogLine | undefined
	/** Calls `listener` with the newest line the call of `eventId` writes in each batch from now on, until `abortSignal` aborts. */
	readonly onLine: (eventId: string, listener: (line: RunLogLine) => void, abortSignal: AbortSignal) => void
	/** Takes lines read from the run's log, in order: lines that name no call are left out. */
	readonly add: (lines: readonly RunLogLine[]) => void
}

/** A {@link CallLog} with no lines yet. */
export function callLog(): CallLog {
	const latest = new Map<string, RunLogLine>()
	const listeners = new Map<string, Set<(line: RunLogLine) => void>>()
	return Object.freeze<CallLog>({
		latest: (eventId) => latest.get(eventId),
		onLine(eventId, listener, abortSignal) {
			if (abortSignal.aborted) return
			const callListeners = listeners.get(eventId) ?? new Set()
			listeners.set(eventId, callListeners)
			callListeners.add(listener)
			abortSignal.addEventListener(
				'abort',
				() => {
					callListeners.delete(listener)
					if (callListeners.size === 0) listeners.delete(eventId)
				},
				{ once: true },
			)
		},
		add(lines) {
			const newest = new Map<string, RunLogLine>()
			for (const line of lines) if (line.eventId !== undefined) newest.set(line.eventId, line)
			for (const [eventId, line] of newest) {
				latest.set(eventId, line)
				for (const listener of listeners.get(eventId) ?? []) listener(line)
			}
		},
	})
}
