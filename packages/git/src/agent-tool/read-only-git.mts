import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { tool, workspace, type ToolContext } from '@mesh-flow/core'
import { z } from 'zod'
import { runGit } from '../run-git.mts'

/** The git commands an agent may run with {@link readOnlyGit}: none of them changes the repository. */
const ReadOnlyCommand = z.enum(['status', 'diff', 'log', 'show', 'blame'])

/**
 * Settings that keep a read from running programs the repository names: an agent can write
 * `.git/config`, and `core.fsmonitor`, `diff.external` and textconv drivers run what it says there.
 */
const safeConfig = ['-c', 'core.fsmonitor=false', '-c', 'core.pager=cat', '-c', 'diff.external=', '--no-pager']

/** Arguments for the commands that show diffs, so no external diff or textconv program runs. */
const noExternalDiff = ['--no-ext-diff', '--no-textconv']

/** Options that would write a file, or run a program after all. */
const refusedOption = /^(?:--output|--ext-diff|--textconv|--exec|--upload-pack)(?:=|$)/u

/** The most lines of output a result holds. */
const maxLines = 2000

/** The most characters of output a result holds. */
const maxLength = 50 * 1024

const ReadOnlyGitInput = z.strictObject({
	repository: z
		.string()
		.refine((folder) => path.isAbsolute(folder), { message: 'Give the absolute path of the repository folder.' })
		.describe('The repository folder, absolute, as the prompt names it'),
	command: ReadOnlyCommand,
	arguments: z
		.array(z.string())
		.default([])
		.describe('Arguments after the command, such as ["--stat", "origin/main"]')
		.refine((given) => !given.some((argument) => refusedOption.test(argument)), {
			message: 'Options that write files or run programs, such as --output and --ext-diff, are refused.',
		}),
})

/** What a {@link readOnlyGit} call returned. A non-zero exit is a result too. */
export interface ReadOnlyGitResult {
	readonly exitCode: number
	/** What git wrote, stdout then stderr, or the start of it when it's longer than 2000 lines or 50 KB. */
	readonly output: string
	/** Whether `output` is only the start. */
	readonly truncated: boolean
	/** The file in the run's workspace with all of the output, when `output` is only the start. */
	readonly fullOutput?: string
}

/**
 * Lets an agent read a repository's git state without a shell: `status`, `diff`, `log`, `show` and
 * `blame`, with their arguments. Nothing it runs changes the repository, and it doesn't run
 * programs the repository's config names. Code commits and pushes, through the connector.
 *
 * ```ts
 * import { readOnlyGit } from '@mesh-flow/git/agent-tool'
 *
 * await reviewer.loop`
 * 	Review the change in ${repository}. See what changed with ${readOnlyGit}.
 * 	When you're done, ${succeed(Review)}.
 * `
 * ```
 */
export const readOnlyGit = tool('git', {
	description: `Runs a read-only git command (status, diff, log, show or blame) in a repository and returns its exit code and output: the first ${String(maxLines)} lines or ${String(maxLength / 1024)} KB, and a file with all of it when there is more.`,
	input: ReadOnlyGitInput,
	action: async (input, context) => readGit(input, context),
	describe: ({ command, arguments: given }, { exitCode }) =>
		`git ${[command, ...given].join(' ')}${exitCode === 0 ? '' : ` (exit code ${String(exitCode)})`}`,
})

async function readGit(input: z.output<typeof ReadOnlyGitInput>, { abortSignal }: ToolContext): Promise<ReadOnlyGitResult> {
	const extra = input.command === 'status' || input.command === 'blame' ? [] : noExternalDiff
	const ran = await runGit([...safeConfig, input.command, ...extra, ...input.arguments], {
		workingDirectory: input.repository,
		abortSignal,
	})
	const whole = [ran.stdout, ran.stderr].filter((text) => text !== '').join('\n')
	const start = firstLines(whole.slice(0, maxLength), maxLines)
	if (start === whole) return Object.freeze({ exitCode: ran.exitCode, output: whole, truncated: false })
	const full = workspace.file(`git/${randomUUID()}.txt`)
	await full.write(whole)
	return Object.freeze({ exitCode: ran.exitCode, output: start, truncated: true, fullOutput: full.location() })
}

/** The first `count` lines of `text`. */
function firstLines(text: string, count: number): string {
	const lines = text.split('\n')
	return lines.length <= count ? text : lines.slice(0, count).join('\n')
}
