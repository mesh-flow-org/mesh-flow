import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

/** How many of a failed command's last lines its error shows. */
const shownLines = 20

/**
 * Runs a program to the end, never through a shell, and hands each line it prints, stdout and
 * stderr, to `log`. A non-zero exit throws, with the last lines it printed. Aborting kills it.
 */
export async function runTool(
	command: readonly [program: string, ...commandArguments: string[]],
	log: (line: string) => void,
	abortSignal: AbortSignal,
): Promise<void> {
	abortSignal.throwIfAborted()
	const [program, ...commandArguments] = command
	const child = spawn(program, commandArguments, { stdio: ['ignore', 'pipe', 'pipe'], signal: abortSignal })
	const last: string[] = []
	const take = (line: string) => {
		log(line)
		last.push(line)
		if (last.length > shownLines) last.shift()
	}
	createInterface({ input: child.stdout }).on('line', take)
	createInterface({ input: child.stderr }).on('line', take)
	const exitCode = await new Promise<number | null>((resolve, reject) => {
		child.once('error', reject)
		child.once('close', resolve)
	})
	if (exitCode !== 0) throw new Error(`${command.join(' ')} exited with ${String(exitCode)}:\n${last.join('\n')}`)
}

/** Whether a program runs and exits with 0, such as `docker version` with a daemon to answer it. */
export async function toolAnswers(
	command: readonly [program: string, ...commandArguments: string[]],
	abortSignal: AbortSignal,
): Promise<boolean> {
	try {
		await runTool(command, () => undefined, abortSignal)
		return true
	} catch {
		abortSignal.throwIfAborted()
		return false
	}
}
