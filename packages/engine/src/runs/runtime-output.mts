import { z } from 'zod'

/**
 * What `GET /runs/:run/output` answers: the end of what the run's runtime wrote to its stdout and
 * stderr in the sandbox, such as a workflow's `console.log`, while the sandbox runs. A paused or
 * finished run has no sandbox to read it from, and a sandbox that hangs may not answer `within`
 * the time it was given.
 */
export const RuntimeOutput = z.discriminatedUnion('sandbox', [
	z.object({ sandbox: z.literal('running'), text: z.string() }),
	z.object({ sandbox: z.literal('not-running') }),
	z.object({ sandbox: z.literal('not-answering'), within: z.string() }),
])
export type RuntimeOutput = z.infer<typeof RuntimeOutput>
