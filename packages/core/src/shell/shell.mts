import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/chord/context'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import type { Duration } from '@mesh-flow/duration'
import { z } from 'zod'
import { toPrompt } from '../render/to-prompt.mts'
import { currentScope } from '../run/run-scope.mts'
import { tool, type Tool } from '../tool/tool.mts'
import { workspaceFile } from '../workspace/workspace-file.mts'

/** What a {@link shell} command did. A command that exits with an error, or runs past its timeout, is a result too, not a throw. */
export interface ShellResult {
	/** Its exit code, or nothing when it was stopped at its timeout. */
	readonly exitCode: number | undefined
	/** Whether it ran past the timeout of a `shell.with({ timeout })`, and was stopped. */
	readonly timedOut: boolean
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

/** What {@link shell}`.with` takes. */
export interface ShellOptions {
	/**
	 * The commands the agent may run, such as `['git status', 'git diff', 'pnpm']`: a command has to
	 * start with one of them, followed by its arguments, and may hold no `;`, `&`, `|`, `$`, `` ` ``,
	 * `<`, `>`, brackets or line breaks, so it can't chain or nest another one. Any command without it.
	 */
	readonly commands?: readonly string[] | undefined
	/** How long a command may run. Past it, the command is stopped and the agent hears so. Without it, until the loop or run stops. */
	readonly timeout?: Duration | undefined
}

/** Characters that let a command run another one: chaining, pipes, substitution, redirection, subshells. */
const chainingCharacters = /[;&|$`<>(){}\r\n]/u

/** What a shell tool takes. */
export interface ShellInput {
	/** The bash command, run in the workspace. */
	readonly command: string
}

/** Makes the shell tool for `options`. */
function makeShell(options: ShellOptions): Tool<ShellInput, ShellResult> {
	const { commands, timeout } = options
	const allowed = commands === undefined ? '' : ` Only these commands, with their arguments: ${commands.join(', ')}.`
	const command = z.string().min(1).describe(`The bash command to run, in the workspace.${allowed}`)
	const input = z.strictObject({
		command:
			commands === undefined
				? command
				: command.refine((given) => isAllowed(given, commands), {
						message: `Only ${commands.join(', ')}, each with its arguments and on its own: no ;, &, |, $, \`, <, >, brackets or line breaks.`,
					}),
	})
	return tool('bash', {
		description: `Runs a bash command in the workspace and returns its exit code with its output and errors: the last ${String(maxLines)} lines or ${String(maxLength / 1024)} KB, and a file with all of it when there is more.${allowed}${timeout === undefined ? '' : ` A command is stopped after ${String(timeout)}.`}`,
		input,
		action: async (given, { abortSignal }) =>
			runCommand(given.command, { workspace: currentScope('Running a shell command').run.workspace, timeout }, abortSignal),
		describe: (given, { exitCode, timedOut }) => {
			if (timedOut) return `${given.command} (stopped after ${String(timeout)})`
			return exitCode === 0 ? given.command : `${given.command} (exit code ${String(exitCode)})`
		},
	})
}

/** Whether `command` is one of `commands` with its arguments, and runs nothing else. */
function isAllowed(command: string, commands: readonly string[]): boolean {
	const trimmed = command.trim()
	if (chainingCharacters.test(trimmed)) return false
	return commands.some((allowed) => trimmed === allowed || trimmed.startsWith(`${allowed} `))
}

/** The shell tool: any command, until the loop or run stops. `with` makes one that allows fewer commands, or stops them sooner. */
export interface Shell extends Tool<ShellInput, ShellResult> {
	/**
	 * A shell tool that only runs `commands`, or stops a command after `timeout`. Both are guidance
	 * for the agent and a guard against its mistakes, not a sandbox: an allowed program can still run
	 * others, such as `pnpm` running a package's scripts.
	 */
	readonly with: (options: ShellOptions) => Tool<ShellInput, ShellResult>
}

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
 * `with` narrows it to some commands, or stops a command that runs too long:
 *
 * ```ts
 * const gitReads = shell.with({
 * 	commands: ['git status', 'git diff', 'git log'],
 * 	timeout: duration.of('1m'),
 * })
 *
 * await reviewer.loop`Review the change in ${repository}. See what changed with ${gitReads}.`
 * ```
 *
 * Called from code it runs the command the same way:
 *
 * ```ts
 * const { exitCode, output } = await shell({
 * 	command: 'du -sh node_modules',
 * })
 * ```
 */
export const shell: Shell = Object.assign(makeShell({}), { with: makeShell })

/** Where a command runs, and how long it may. */
interface CommandSetting {
	readonly workspace: string
	readonly timeout: Duration | undefined
}

async function runCommand(command: string, { workspace, timeout }: CommandSetting, abortSignal: AbortSignal): Promise<ShellResult> {
	const environment = new NodeExecutionEnv({ cwd: workspace })
	let output = ''
	const ran = await environment.exec(
		command,
		{
			// Past either, Pi keeps the whole output in a file of its own.
			spill: { afterBytes: maxLength, afterLines: maxLines },
			...(timeout === undefined ? {} : { timeout: timeout.to('s') }),
			onOutput: (text) => {
				output = keptEnd(output + text, 2 * maxLength)
			},
		},
		withAbortSignal(abortSignal, BACKGROUND_CONTEXT),
	)
	const timedOut = !ran.ok && ran.error.code === 'timeout' && !abortSignal.aborted
	if (!ran.ok && !timedOut) {
		await removeSpill(ran.error.spillPath)
		throw ran.error
	}
	const exitCode = ran.ok ? ran.value.exitCode : undefined
	const spillPath = ran.ok ? ran.value.spillPath : ran.error.spillPath
	const end = lastLines(keptEnd(output, maxLength), maxLines)
	const fullOutput = spillPath === undefined ? undefined : await keepSpill(spillPath)
	const truncated = end !== output || fullOutput !== undefined
	return Object.freeze({
		exitCode,
		timedOut,
		output: end,
		truncated,
		...(fullOutput === undefined ? {} : { fullOutput }),
		[toPrompt]: () => {
			const shown = truncated ? `The end of the output${fullOutput === undefined ? '' : `, all of it is in ${fullOutput}`}:\n` : ''
			const ending = exitCode === undefined ? `Stopped after ${String(timeout)}, before it exited.` : `Exit code ${String(exitCode)}.`
			return `${ending}\n${shown}${end}`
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
