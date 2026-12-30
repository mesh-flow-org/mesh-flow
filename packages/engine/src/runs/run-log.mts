import { RunEventId } from '@mesh-flow/protocol'
import { z } from 'zod'

/**
 * One line of a run's log: what the engine did for the run, such as making its sandbox, and what
 * its host tools said while they ran, such as git's progress. Never a credential: the log isn't secret.
 */
export const RunLogLine = z.object({
	/** When it was written. */
	at: z.iso.datetime(),
	/** Who wrote it: `engine`, or the name of the host tool. */
	source: z.string(),
	/** What it said: one line, without its line break. */
	text: z.string(),
	/** For a host tool's line, the run event of the call that wrote it, so the run view can show it on that call's bar. */
	eventId: RunEventId.optional(),
})
export type RunLogLine = z.infer<typeof RunLogLine>

/**
 * What `GET /runs/:run/log` answers: the lines after the cursor asked for, the cursor to ask with
 * next, and whether there are more lines after these already.
 */
export const RunLogPage = z.object({
	lines: z.array(RunLogLine),
	cursor: z.number().int().nonnegative(),
	more: z.boolean(),
})
export type RunLogPage = z.infer<typeof RunLogPage>

/** The source of the lines the engine itself writes to a run's log. */
export const engineLogSource = 'engine'

/** How many lines one read of a run's log answers with at most: a reader asks again from the cursor for more. */
export const logPageLines = 1000
