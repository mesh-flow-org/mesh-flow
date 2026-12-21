import { readdir } from 'node:fs/promises'
import { tool, type ToolContext } from '@mesh-flow/core'
import { duration, type Duration } from '@mesh-flow/duration'
import { z } from 'zod'
import { Directory, projectFile, workingDirectoryOf } from '../directory.mts'
import { writeInstallLog } from '../install-log.mts'
import { resultOf, type InstallOutcome, type InstallResult } from '../install-result.mts'
import { quietArguments, runDotnet } from '../run-dotnet.mts'
import { targetOf, type DotnetCheckout, type DotnetTargetOptions } from '../target.mts'

/** How `installDependencies` runs, besides the solution or project it restores. */
export interface InstallOptions extends DotnetTargetOptions {
	/**
	 * Gives up after this long and reports the restore as failed, for a source that never answers.
	 * An hour when left out; `'indefinite'` sets no limit.
	 */
	readonly timeout?: Duration | 'indefinite'
}

/** How long a restore may take when `timeout` is left out. */
const defaultTimeout = duration.of('1h')

/** The parts of a `Duration`, which is what of one crosses into the tool's input. */
const DurationParts = z.object({
	days: z.number(),
	hours: z.number(),
	minutes: z.number(),
	seconds: z.number(),
	milliseconds: z.number(),
})

/** Whether `dotnet` has something to restore in a directory: a solution or project at its root. */
async function hasProjectAtRoot(directory: string): Promise<boolean> {
	const entries = await readdir(directory)
	return entries.some((entry) => projectFile.test(entry))
}

/** The restore as a tool, so a run's events show it. A rerun restores again, which changes nothing that's restored. */
const installTool = tool('dotnetInstallDependencies', {
	description: 'Restores the NuGet packages of the .NET solution or project in a directory',
	input: z.object({
		directory: Directory,
		timeout: z.union([z.literal('indefinite'), DurationParts]),
	}),
	action: async ({ directory, timeout }, { abortSignal }): Promise<InstallOutcome> => {
		const workingDirectory = workingDirectoryOf(directory)
		if (workingDirectory === directory && !(await hasProjectAtRoot(directory)))
			return {
				state: 'nothing to install',
				detail: `${directory} has no solution or project at its root, so nothing is restored.`,
			}
		const timeLimit = timeout === 'indefinite' ? undefined : duration(timeout)
		// The timer runs inside the sandbox, whose clock can jump across a pause; that's fine, since the
		// engine aborts the run before it pauses.
		const timedOut = timeLimit?.toAbortSignal()
		const output = await runDotnet(['restore', directory, ...quietArguments], {
			workingDirectory,
			abortSignal: AbortSignal.any([abortSignal, ...(timedOut === undefined ? [] : [timedOut])]),
		}).then(
			(result) => (result.succeeded ? undefined : `${result.stdout}\n${result.stderr}`.trim()),
			// A restore that couldn't run, such as without an SDK, or that its time limit stopped, failed.
			(error: unknown) => {
				abortSignal.throwIfAborted()
				return error instanceof Error ? error.message : String(error)
			},
		)
		if (output === undefined) return { state: 'installed', detail: `The NuGet packages of ${directory} are restored (dotnet restore).` }
		const stopped = timedOut?.aborted === true ? `Stopped after ${String(timeLimit)}.\n` : ''
		const log = await writeInstallLog(directory, `${stopped}${output}`)
		return { state: 'failed', detail: `Restoring the NuGet packages of ${directory} failed; the output is in ${log}.` }
	},
	describe: ({ directory }, { state }) => `${directory}: ${state}`,
})

/**
 * Restores the NuGet packages of the checkout's solution or project with `dotnet restore`. Call it
 * before a developer starts, so it can build and run the tests from its first step: making sure
 * the dependencies are there is the workflow's job, and the agent may still add or change packages
 * itself. `options.target` names the solution or project when the checkout has none at its root,
 * or more than one; without one, a checkout with nothing at its root has nothing to install.
 *
 * A failed restore isn't the run's end, since a broken reference may be what the work is about:
 * the result says where the output is, in a file, so a prompt with the result in it stays the same
 * on a rerun. A restore that can't run, as without an SDK, fails the same way; `dotnet.sdkInstalled`
 * checks for one first.
 *
 * Runs in the sandbox, with the SDK of the sandbox's image; packages come from the NuGet sources the
 * checkout restores from, such as `nugetOrg` in the sandbox's `registries`.
 *
 * @param checkout - The checkout to restore: anything with a `directory`, such as a connector's checkout.
 * @param options - `target`: the solution or project, relative to the checkout. `timeout`: how long
 * the restore may take, an hour by default.
 * @param context - Leave it out in workflow code, where the run's signal stops the call. Pass the
 * context a tool's action got when you call this from a tool of your own.
 * @returns How it went, which renders as a sentence that says so in a prompt.
 * @throws With the stop's reason, when the run stops.
 *
 * @example Before the developer starts
 * ```ts
 * const dependencies = await dotnet.installDependencies(repository)
 * await developer.loop`
 * 	Implement ${plan} in ${repository}.
 * 	${dependencies}
 * `
 * ```
 */
export async function installDependencies(
	checkout: DotnetCheckout,
	options: InstallOptions = {},
	context?: ToolContext,
): Promise<InstallResult> {
	const timeout = options.timeout ?? defaultTimeout
	return resultOf(await installTool({ directory: targetOf(checkout, options), timeout }, context))
}
