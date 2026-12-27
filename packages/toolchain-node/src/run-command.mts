import { duration } from '@mesh-flow/core'
import { execa } from 'execa'

/** What a command came back with. A failed exit is a result, not an error: a failed install is one. */
export interface CommandResult {
	readonly succeeded: boolean
	/** What the command wrote, both streams as they came, or why it couldn't start. */
	readonly output: string
}

/** What `runCommand` takes besides the command. */
export interface RunCommandOptions {
	/** The directory the command runs in. */
	readonly workingDirectory: string
	/** Variables to set on top of the sandbox's own. */
	readonly environment?: Readonly<Record<string, string>>
	/** Aborting it stops the command and what it started; the call resolves once the command is gone. */
	readonly abortSignal: AbortSignal
}

/** How long the command and what it started get after a stop before they're killed outright. */
const forceKillAfter = duration.of('2s')

/** npm writes more than execa's default on a large install, which would count as a failure. */
const maxOutputBytes = 16 * 1024 * 1024

/** Whether processes run in groups of their own here, which a signal to the group reaches all of. */
const hasProcessGroups = process.platform !== 'win32'

/**
 * Runs a command, such as `npm ci`, in a process group of its own, which is what a stop goes to:
 * a lifecycle script's processes go too. Never rejects: a command that fails, can't start or is
 * stopped comes back as `succeeded: false`, and the caller checks its signal to tell a stop apart.
 */
export async function runCommand(command: readonly [string, ...string[]], options: RunCommandOptions): Promise<CommandResult> {
	const [program, ...commandArguments] = command
	const { abortSignal } = options
	const subprocess = execa(program, commandArguments, {
		cwd: options.workingDirectory,
		env: options.environment ?? {},
		stdin: 'ignore',
		all: true,
		maxBuffer: maxOutputBytes,
		reject: false,
		detached: hasProcessGroups,
	})
	let exited = false
	const noteExit = () => {
		exited = true
	}
	subprocess.then(noteExit, noteExit)
	const stop = () => {
		// A pid is reused once its process is gone: never signal one that has exited.
		if (exited) return
		killTree(subprocess.pid)
		setTimeout(() => {
			// The group goes even when the command itself is gone, since a script that ignores the stop would live on.
			if (hasProcessGroups || !exited) killTree(subprocess.pid, 'SIGKILL')
		}, forceKillAfter.to('ms')).unref()
	}
	abortSignal.addEventListener('abort', stop, { once: true })
	if (abortSignal.aborted) stop()
	try {
		const result = await subprocess
		const output = result.all.trim()
		if (result.failed)
			return { succeeded: false, output: output === '' ? (result.message ?? 'The command failed and wrote nothing.') : output }
		return { succeeded: true, output }
	} finally {
		abortSignal.removeEventListener('abort', stop)
	}
}

/** Stops the command and what it started. */
function killTree(pid: number | undefined, processSignal: NodeJS.Signals = 'SIGTERM'): void {
	if (pid === undefined) return
	try {
		if (hasProcessGroups) process.kill(-pid, processSignal)
		else void execa('taskkill', ['/pid', String(pid), '/T', '/F'], { reject: false })
	} catch {
		// Already gone.
	}
}
