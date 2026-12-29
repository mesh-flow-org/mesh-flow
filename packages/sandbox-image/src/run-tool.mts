import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

/** How many of a failed command's last lines its error shows, here and in a backend's own build. */
export const failedOutputLines = 20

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
	const lastLines: string[] = []
	const keepLine = (line: string) => {
		log(line)
		lastLines.push(line)
		if (lastLines.length > failedOutputLines) lastLines.shift()
	}
	createInterface({ input: child.stdout }).on('line', keepLine)
	createInterface({ input: child.stderr }).on('line', keepLine)
	const exitCode = await new Promise<number | null>((resolve, reject) => {
		child.once('error', reject)
		child.once('close', resolve)
	})
	if (exitCode !== 0) throw new Error(`${command.join(' ')} exited with ${String(exitCode)}:\n${lastLines.join('\n')}`)
}

/**
 * What a program prints when it runs and exits with 0, such as `docker version` with a daemon to
 * answer it, or nothing when it doesn't.
 */
export async function toolAnswer(
	command: readonly [program: string, ...commandArguments: string[]],
	abortSignal: AbortSignal,
): Promise<string | undefined> {
	const lines: string[] = []
	try {
		await runTool(command, (line) => lines.push(line), abortSignal)
		return lines.join('\n')
	} catch {
		abortSignal.throwIfAborted()
		return undefined
	}
}
