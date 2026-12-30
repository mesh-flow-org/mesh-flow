import type { Readable } from 'node:stream'
import { duration } from '@mesh-flow/duration'
import { execa, ExecaError } from 'execa'
import { outputLines } from './output-lines.mts'

/** What a git invocation came back with. A non-zero exit is a result, not an error. */
export interface GitResult {
	/** Whether git exited with 0. */
	readonly ok: boolean
	/** Git's exit code: 0, or what the command says a non-zero one means. */
	readonly exitCode: number
	/** Everything git wrote to stdout. */
	readonly stdout: string
	/** Everything git wrote to stderr: progress and errors. */
	readonly stderr: string
	/** What ran, starting with `git`, for a log line or an error. */
	readonly command: readonly string[]
}

/** What `runGit` takes besides the arguments. */
export interface RunGitOptions {
	/** The directory git runs in. */
	readonly workingDirectory: string
	/**
	 * On top of the process's environment, less the variables that make git ask for a login (see
	 * `askPassVariables`). Credentials go here, never in the arguments: a process list shows
	 * arguments. A credential helper set here through `GIT_CONFIG_*` is dropped, as every helper is;
	 * one a caller really wants goes in a client's `gitConfig`.
	 */
	readonly environment?: Readonly<Record<string, string>> | undefined
	/** Aborting it kills git and the helpers it started, and rejects the call with the signal's reason. */
	readonly abortSignal: AbortSignal
	/**
	 * Hears git's stdout and stderr line by line while it runs, such as a run's log, with progress
	 * lines thinned out (see `outputLines`). The result still has all of it.
	 */
	readonly output?: ((line: string) => void) | undefined
}

/** How long git gets after a stop before it's killed outright. */
const forceKillAfter = duration.of('2s')

/** How much of git's output is kept: more than this fails the call. */
const maxOutputBytes = 16 * 1024 * 1024

/**
 * Inherited variables that make git ask a program for a user name or password, such as the one
 * an editor's terminal sets so git asks in the editor. Nobody answers it for the engine, so git
 * would wait forever. Left out of git's environment, whatever their case on Windows.
 */
const askPassVariables: ReadonlySet<string> = new Set(['GIT_ASKPASS', 'SSH_ASKPASS'])

/**
 * What every git call runs with, so git never asks anyone for anything: no terminal prompt, no
 * Git Credential Manager window. A refused login fails the call at once instead. Git's messages
 * are in English, whatever the user's language, so `remoteRefused` can read them.
 */
const neverAskEnvironment: Readonly<Record<string, string>> = Object.freeze({
	GIT_TERMINAL_PROMPT: '0',
	GCM_INTERACTIVE: 'never',
	LANGUAGE: 'en',
})

/**
 * Config before every command, for the same reason: an empty `core.askPass` also stops git from
 * falling back to `SSH_ASKPASS`, and an empty `credential.helper` drops every helper the user's
 * config has, such as Git Credential Manager. Credentials come from the caller's `environment`.
 */
const neverAskConfigArguments: readonly string[] = ['-c', 'core.askPass=', '-c', 'credential.helper=']

/**
 * Runs `git <args>`: the one place that spawns git. Git never asks anyone for a login, so a
 * refused one fails the call at once. A non-zero exit comes back as `ok: false`, so callers
 * branch on it; everything else (git missing, a stop) rejects. Git runs in a process
 * group of its own, which is what a stop goes to: killing git alone leaves `git-remote-https`
 * holding the pipes, and the call would never settle.
 */
export async function runGit(commandArguments: readonly string[], options: RunGitOptions): Promise<GitResult> {
	const { abortSignal } = options
	abortSignal.throwIfAborted()
	const subprocess = execa('git', [...neverAskConfigArguments, ...commandArguments], {
		cwd: options.workingDirectory,
		env: { ...inheritedEnvironment(), ...neverAskEnvironment, ...options.environment },
		extendEnv: false,
		stdin: 'ignore',
		maxBuffer: maxOutputBytes,
		reject: false,
		detached: process.platform !== 'win32',
	})
	if (options.output !== undefined) follow(subprocess, options.output)
	let exited = false
	let forceKill: NodeJS.Timeout | undefined
	// Execa settles once the pipes close, so git and the helpers holding them are gone by then.
	const noteExit = () => {
		exited = true
		clearTimeout(forceKill)
	}
	subprocess.then(noteExit, noteExit)
	const stop = () => {
		// A pid is reused once its process is gone: never signal one that has exited.
		if (exited) return
		killTree(subprocess.pid)
		forceKill = setTimeout(() => {
			if (!exited) killTree(subprocess.pid, 'SIGKILL')
		}, forceKillAfter.to('ms')).unref()
	}
	abortSignal.addEventListener('abort', stop, { once: true })
	try {
		const result = await subprocess
		if (abortSignal.aborted) throw stoppedWith(abortSignal)
		// No exit code means git never ran, or a signal other than our stop ended it.
		if (result.exitCode === undefined) throw new Error(`git could not run: ${result.message}`, { cause: result })
		return {
			ok: result.exitCode === 0,
			exitCode: result.exitCode,
			stdout: result.stdout,
			stderr: result.stderr,
			command: ['git', ...commandArguments],
		}
	} catch (error) {
		if (abortSignal.aborted) throw stoppedWith(abortSignal)
		if (error instanceof ExecaError) throw new Error(`git could not run: ${error.message}`, { cause: error })
		throw error
	} finally {
		abortSignal.removeEventListener('abort', stop)
	}
}

/** The engine's environment without the variables that make git ask a program for a login. */
function inheritedEnvironment(): Record<string, string | undefined> {
	return Object.fromEntries(Object.entries(process.env).filter(([name]) => !askPassVariables.has(name.toUpperCase())))
}

/** Hands what git writes to `output`, a line at a time, one splitter per stream so their lines don't mix. */
function follow(subprocess: { readonly stdout: Readable | null; readonly stderr: Readable | null }, output: (line: string) => void): void {
	for (const stream of [subprocess.stdout, subprocess.stderr]) {
		const lines = outputLines(output)
		// Its own decoder, so a character split over two chunks reads whole, and execa's reading isn't changed.
		const decoder = new TextDecoder()
		stream?.on('data', (chunk: Uint8Array) => {
			lines.write(decoder.decode(chunk, { stream: true }))
		})
		const finish = () => {
			lines.write(decoder.decode())
			lines.end()
		}
		// A stream that closes or fails without an `end` still hands on what it holds at once.
		stream?.on('end', finish)
		stream?.on('close', finish)
		stream?.on('error', finish)
	}
}

function stoppedWith(abortSignal: AbortSignal): Error {
	return abortSignal.reason instanceof Error ? abortSignal.reason : new Error('The call was stopped.')
}

/** Stops git and the helpers it started. */
function killTree(pid: number | undefined, processSignal: NodeJS.Signals = 'SIGTERM'): void {
	if (pid === undefined) return
	try {
		if (process.platform === 'win32') void execa('taskkill', ['/pid', String(pid), '/T', '/F'], { reject: false })
		else process.kill(-pid, processSignal)
	} catch {
		// Already gone.
	}
}
