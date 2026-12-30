import type { RunLogLine } from '../_shared/runs.mts'

/**
 * The newest line each host tool's call wrote to the run's log, by the run event of the call, so
 * the call's bar can show what it is doing while it runs, such as git's progress on a clone.
 */
export interface CallLog {
	/** The newest line the call of run event `event` wrote, if it wrote one. */
	readonly latest: (event: string) => RunLogLine | undefined
	/** Calls `listener` with each line the call of `event` writes from now on, until `abortSignal` aborts. */
	readonly onLine: (event: string, listener: (line: RunLogLine) => void, abortSignal: AbortSignal) => void
	/** Takes lines read from the run's log, in order: lines that name no call are left out. */
	readonly add: (lines: readonly RunLogLine[]) => void
}

/** A {@link CallLog} with no lines yet. */
export function callLog(): CallLog {
	const latest = new Map<string, RunLogLine>()
	const listeners = new Map<string, Set<(line: RunLogLine) => void>>()
	return Object.freeze<CallLog>({
		latest: (event) => latest.get(event),
		onLine(event, listener, abortSignal) {
			if (abortSignal.aborted) return
			const own = listeners.get(event) ?? new Set()
			listeners.set(event, own)
			own.add(listener)
			abortSignal.addEventListener(
				'abort',
				() => {
					own.delete(listener)
					if (own.size === 0) listeners.delete(event)
				},
				{ once: true },
			)
		},
		add(lines) {
			const newest = new Map<string, RunLogLine>()
			for (const line of lines) if (line.event !== undefined) newest.set(line.event, line)
			for (const [event, line] of newest) {
				latest.set(event, line)
				for (const listener of listeners.get(event) ?? []) listener(line)
			}
		},
	})
}
