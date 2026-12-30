import { formatCommand } from './commands.mts'
import { runGit, type GitResult, type RunGitOptions } from './run-git.mts'

/**
 * A git command that hasn't run yet. What happens depends on how it's used:
 *
 * - `await command` runs it and throws when git exits non-zero. For the common case, where the
 *   caller can't go on without it.
 * - `await command.run()` runs it and never throws for a non-zero exit: look at `ok`, `exitCode`
 *   and `stderr`. For a question git answers with its exit code, such as `showRef`.
 * - `await command.attempt()` runs it and swallows everything, result and errors. For cleanup in
 *   an error path, such as `rebaseAbort`, where its own failure mustn't hide the first one.
 * - `String(command)` or `${command}` renders it as a shell line, for a prompt or a log. Nothing
 *   runs.
 */
export interface GitCommand extends PromiseLike<GitResult> {
	/** The arguments, without the leading `git`. */
	readonly commandArguments: readonly string[]
	/** Runs it; a non-zero exit comes back as `ok: false`, not as an error. */
	readonly run: () => Promise<GitResult>
	/** Runs it and swallows the result and any error, for cleanup. */
	readonly attempt: () => Promise<void>
	/** The shell line, without the client's `-c` config. Nothing runs. */
	readonly toString: () => string
}

/** What `gitCommand` takes besides the arguments: how it runs, and what goes before the arguments when it does. */
export interface GitCommandOptions extends RunGitOptions {
	/** Arguments before the command's own on every run, such as `-c key=value`, left out when the command is rendered. */
	readonly prefix?: readonly string[]
}

/** A command over `commandArguments` that runs with `options` when used. */
export function gitCommand(commandArguments: readonly string[], options: GitCommandOptions): GitCommand {
	const run = () => {
		options.output?.(`$ ${formatCommand(commandArguments)}`)
		return runGit([...(options.prefix ?? []), ...commandArguments], options)
	}
	const succeed = async (): Promise<GitResult> => {
		const result = await run()
		if (!result.ok) throw commandFailed(commandArguments, result)
		return result
	}
	return Object.freeze<GitCommand>({
		commandArguments,
		run,
		attempt: async () => {
			try {
				await run()
			} catch {
				// Best effort: a stop or a missing git while cleaning up is not the caller's problem.
			}
		},
		toString: () => formatCommand(commandArguments),
		// oxlint-disable-next-line unicorn/no-thenable -- awaiting a command is how it runs; that is the point of it
		then: (onFulfilled, onRejected) => succeed().then(onFulfilled, onRejected),
	})
}

/**
 * The error an awaited command throws when git exits non-zero: the command and what git said.
 * For a caller that ran it with `run()` to look at the result first.
 */
export function commandFailed(commandArguments: readonly string[], result: GitResult): Error {
	const detail = withoutProgress(result.stderr) || result.stdout.trim()
	return new Error(`\`${formatCommand(commandArguments)}\` failed (exit ${String(result.exitCode)})${detail === '' ? '' : `: ${detail}`}`)
}

/**
 * Git's output without the progress reports a `--progress` writes, which a terminal overwrites
 * with each `\r`: only the last report of each line is kept.
 */
function withoutProgress(output: string): string {
	return output
		.split('\n')
		.map((line) => line.split('\r').findLast((part) => part.trim() !== '') ?? '')
		.filter((line) => line.trim() !== '')
		.join('\n')
		.trim()
}
