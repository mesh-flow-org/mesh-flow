import { tool, type ToolContext } from '@mesh-flow/core'
import { z } from 'zod'
import { runDotnet } from './run-dotnet.mts'

/** The check as a tool, so a run's events show it. */
const sdkInstalledTool = tool('dotnetSdkInstalled', {
	description: 'Whether the sandbox has a .NET SDK',
	input: z.object({}),
	action: async (_, { abortSignal }): Promise<boolean> => {
		const sdks = await runDotnet(['--list-sdks'], { workingDirectory: process.cwd(), abortSignal }).then(
			(result) => (result.succeeded ? result.stdout.trim() : ''),
			// No `dotnet` that runs is no SDK.
			() => {
				abortSignal.throwIfAborted()
				return ''
			},
		)
		return sdks !== ''
	},
})

/**
 * Whether the sandbox's image has a .NET SDK, which every tool and check of this package runs.
 * Call it first in a workflow, so a run on the wrong image stops before it touches anything,
 * rather than hours later when a developer hands in and the checks fail.
 *
 * @param context - Leave it out in workflow code, where the run's signal stops the call. Pass the
 * context a tool's action got when you call this from a tool of your own.
 * @returns Whether `dotnet --list-sdks` lists an SDK. A `dotnet` that only has runtimes, or none, has none.
 * @throws With the stop's reason, when the run stops.
 *
 * @example First in a workflow
 * ```ts
 * if (!(await dotnet.sdkInstalled())) throw new Error('The sandbox image has no .NET SDK: use one that has.')
 * ```
 */
export function sdkInstalled(context?: ToolContext): Promise<boolean> {
	return sdkInstalledTool({}, context)
}
