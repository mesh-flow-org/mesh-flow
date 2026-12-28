import { CommandExitError, type Sandbox as E2bSdkSandbox } from 'e2b'
import { quote } from 'shell-quote'
import type { BackendLifetime } from '../backend-lifetime.mts'
import type { PausedSandbox } from '../paused-sandbox.mts'
import type { Command, ExecOptions, ExecResult, Sandbox, StartInBackgroundOptions } from '../sandbox.mts'
import type { SandboxSpecification } from '../sandbox-specification.mts'
import { startInOwnSession } from '../start-in-own-session.mts'
import { temporaryFileOf } from '../temporary-file.mts'

/** A running E2B sandbox. Its id is E2B's own sandbox id. */
export class E2bSandbox implements Sandbox {
	readonly #sandbox: E2bSdkSandbox
	readonly #specification: SandboxSpecification
	readonly #lifetime: BackendLifetime

	constructor(sandbox: E2bSdkSandbox, specification: SandboxSpecification, lifetime: BackendLifetime) {
		this.#sandbox = sandbox
		this.#specification = specification
		this.#lifetime = lifetime
		lifetime.track(this.id, async (abortSignal) => {
			await sandbox.kill({ signal: abortSignal })
		})
	}

	get id(): string {
		return this.#sandbox.sandboxId
	}

	async exec(command: Command, options: ExecOptions): Promise<ExecResult> {
		const abortSignal = this.#lifetime.bind(options.abortSignal)
		try {
			// E2B runs a command line through a shell, so the arguments are quoted for it.
			const result = await this.#sandbox.commands.run(quote(command), {
				envs: { ...options.environment },
				...(options.workingDirectory === undefined ? {} : { cwd: options.workingDirectory }),
				// No time limit of its own: the signal decides how long a command may take.
				timeoutMs: 0,
				signal: abortSignal,
			})
			return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }
		} catch (error) {
			if (!isExitWithOutput(error)) throw error
			return { exitCode: error.exitCode, stdout: error.stdout, stderr: error.stderr }
		}
	}

	startInBackground(command: Command, options: StartInBackgroundOptions): Promise<void> {
		return startInOwnSession(this, command, options)
	}

	readFile(path: string, abortSignal: AbortSignal): Promise<string> {
		return this.#sandbox.files.read(path, { signal: this.#lifetime.bind(abortSignal) })
	}

	async writeFile(path: string, content: string | Uint8Array, abortSignal: AbortSignal): Promise<void> {
		const bound = this.#lifetime.bind(abortSignal)
		const temporary = temporaryFileOf(path)
		await this.#sandbox.files.write(temporary, content, { signal: bound })
		await this.#sandbox.files.rename(temporary, path, { signal: bound })
	}

	async pause(abortSignal: AbortSignal): Promise<PausedSandbox> {
		await this.#sandbox.pause({ signal: this.#lifetime.bind(abortSignal) })
		this.#lifetime.untrack(this.id)
		return { backend: 'e2b', id: this.id, specification: this.#specification }
	}

	destroy(abortSignal: AbortSignal): Promise<void> {
		return this.#lifetime.destroy(this.id, abortSignal)
	}
}

/** E2B throws when a command exits with a non-zero code; here that is a result. */
function isExitWithOutput(error: unknown): error is CommandExitError {
	return error instanceof CommandExitError && typeof error.stdout === 'string' && typeof error.stderr === 'string'
}
