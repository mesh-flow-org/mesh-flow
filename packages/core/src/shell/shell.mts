import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/chord/context'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import { z } from 'zod'
import { toPrompt } from '../render/to-prompt.mts'
import { currentScope } from '../run/run-scope.mts'
import { tool } from '../tool/tool.mts'
import { workspaceFile } from '../workspace/workspace-file.mts'

/** What a {@link shell} command did. A command that exits with an error is a result too, not a throw. */
export interface ShellResult {
	readonly exitCode: number
	/** Its output and errors as they came, or the end of them when they're longer than 2000 lines or 50 KB. */
	readonly output: string
	/** Whether `output` is only the end. */
	readonly truncated: boolean
	/** The file in the run's workspace with all of the output, when `output` is only the end. */
	readonly fullOutput?: string
	[toPrompt](): string
}

/** The most lines of output a result holds. */
const maxLines = 2000

/** The most characters of output a result holds. */
const maxLength = 50 * 1024

/** The folder in the workspace that keeps output too long for a result. */
const outputFolder = 'shell'

const ShellInput = z.strictObject({
	command: z.string().min(1).describe('The bash command to run, in the workspace'),
})

/**
 * Runs a bash command in the run's workspace. Agents get no shell unless a loop names this tool in
 * its template, so a reviewer of the workflow sees which loops can run anything in the sandbox.
 * They read, write, edit and search files without it. Prefer a narrower tool where there is one,
 * such as a toolchain's `runScript`.
 *
 * ```ts
 * await developer.loop`
 * 	Find out why the build of ${repository} is slow. You may run commands with ${shell}.
 * 	When you know, ${succeed(Findings)}.
 * `
 * ```
 *
 * Called from code it runs the command the same way:
 *
 * ```ts
 * const { exitCode, output } = await shell({
 * 	command: 'du -sh node_modules',
 * })
 * ```
 *
 * The command runs until it exits or the loop or run is stopped: a limit on the loop bounds it.
 */
export const shell = tool('bash', {
	description: `Runs a bash command in the workspace and returns its exit code with its output and errors: the last ${String(maxLines)} lines or ${String(maxLength / 1024)} KB, and a file with all of it when there is more.`,
	input: ShellInput,
	action: async ({ command }, { abortSignal }) => runCommand(command, currentScope('Running a shell command').run.workspace, abortSignal),
	describe: ({ command }, { exitCode }) => (exitCode === 0 ? command : `${command} (exit code ${String(exitCode)})`),
})

async function runCommand(command: string, workspace: string, abortSignal: AbortSignal): Promise<ShellResult> {
	const environment = new NodeExecutionEnv({ cwd: workspace })
	let output = ''
	const ran = await environment.exec(
		command,
		{
			// Past either, Pi keeps the whole output in a file of its own.
			spill: { afterBytes: maxLength, afterLines: maxLines },
			onOutput: (text) => {
				output = keptEnd(output + text, 2 * maxLength)
			},
		},
		withAbortSignal(abortSignal, BACKGROUND_CONTEXT),
	)
	if (!ran.ok) {
		await removeSpill(ran.error.spillPath)
		throw ran.error
	}
	const { exitCode, spillPath } = ran.value
	const end = lastLines(keptEnd(output, maxLength), maxLines)
	const fullOutput = spillPath === undefined ? undefined : await keepSpill(spillPath)
	const truncated = end !== output || fullOutput !== undefined
	return Object.freeze({
		exitCode,
		output: end,
		truncated,
		...(fullOutput === undefined ? {} : { fullOutput }),
		[toPrompt]: () => {
			const shown = truncated ? `The end of the output${fullOutput === undefined ? '' : `, all of it is in ${fullOutput}`}:\n` : ''
			return `Exit code ${String(exitCode)}.\n${shown}${end}`
		},
	})
}

/** The last `length` characters of `text`. */
function keptEnd(text: string, length: number): string {
	return text.length <= length ? text : text.slice(-length)
}

/** The last `count` lines of `text`. */
function lastLines(text: string, count: number): string {
	const lines = text.split('\n')
	return lines.length <= count ? text : lines.slice(-count).join('\n')
}

/** Moves Pi's file with the whole output into the run's workspace, where the agent's tools find it, and says where. */
async function keepSpill(spillPath: string): Promise<string> {
	const location = workspaceFile(`${outputFolder}/${randomUUID()}.txt`).location()
	await mkdir(path.dirname(location), { recursive: true })
	await copyFile(spillPath, location)
	await removeSpill(spillPath)
	return location
}

async function removeSpill(spillPath: string | undefined): Promise<void> {
	if (spillPath !== undefined) await rm(spillPath, { force: true })
}
