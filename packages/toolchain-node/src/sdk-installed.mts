import { tool, type ToolContext } from '@mesh-flow/core'
import { z } from 'zod'
import { runCommand } from './run-command.mts'

/** The check as a tool, so a run's events show it. */
const sdkInstalledTool = tool('nodeSdkInstalled', {
	description: 'Whether npm runs in the sandbox',
	input: z.object({}),
	action: async (_, { abortSignal }): Promise<boolean> => {
		const result = await runCommand(['npm', '--version'], { workingDirectory: process.cwd(), abortSignal })
		abortSignal.throwIfAborted()
		return result.succeeded
	},
})

/**
 * Whether the sandbox's image has the Node.js toolchain this package runs: npm. Node.js itself
 * always runs there, since workflow code does, but an image can leave npm out. Call it first in a
 * workflow, so a run on the wrong image stops before it touches anything, rather than at its
 * first install.
 *
 * @param context - Leave it out in workflow code, where the run's signal stops the call. Pass the
 * context a tool's action got when you call this from a tool of your own.
 * @returns Whether `npm --version` runs.
 * @throws With the stop's reason, when the run stops.
 *
 * @example First in a workflow
 * ```ts
 * if (!(await node.sdkInstalled())) throw new Error('The sandbox image has no npm: use a node image.')
 * ```
 */
export function sdkInstalled(context?: ToolContext): Promise<boolean> {
	return sdkInstalledTool({}, context)
}
