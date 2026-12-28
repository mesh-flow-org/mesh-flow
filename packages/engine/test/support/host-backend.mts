import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, existsSync, openSync, readFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type {
	Command,
	ExecOptions,
	ExecResult,
	HeldSandbox,
	PausedSandbox,
	Sandbox,
	SandboxBackend,
	StartInBackgroundOptions,
} from '@mesh-flow/sandbox'
import { isBuiltImage, SandboxSpecification } from '@mesh-flow/sandbox'
import { z } from 'zod'
import { hasErrorCode } from '../../src/errors.mts'

const HostSandboxState = z.object({
	state: z.enum(['running', 'paused']),
	pids: z.array(z.int()),
	specification: SandboxSpecification,
})
type HostSandboxState = z.infer<typeof HostSandboxState>

/** Paths in a host sandbox start with this; each sandbox maps it to a directory of its own. */
export const hostSandboxRoot = '/sandbox/'

/** The layout to give an engine that runs on {@link hostBackend}. */
export const hostSandboxLayout = { mailbox: '/sandbox/mailbox', app: '/sandbox/app' }

/**
 * A stand-in backend for tests: a "sandbox" is a directory on this machine, its commands run on
 * the host, and a pause stops its background processes with `SIGSTOP`. Its state lives on disk,
 * so a second instance (after a crash) can list and remove what the first left behind.
 *
 * Every `/sandbox/` in a path, argument or environment value points into the sandbox's own
 * directory, so two sandboxes don't share files.
 *
 * It calls itself `gvisor`, because `BackendName` only has the real backends.
 */
export function hostBackend(root: string): SandboxBackend & { readonly root: string } {
	const running = new Set<string>()
	let closed = false
	/** The images imported, by reference. They're only names here: every sandbox runs on the host. */
	const images = new Set<string>()

	const stateFile = (id: string) => path.join(root, id, 'state.json')
	const readState = async (id: string): Promise<HostSandboxState> =>
		HostSandboxState.parse(JSON.parse(await readFile(stateFile(id), 'utf8')))
	/** Its state, or `undefined` for a sandbox being removed: its folder can outlast its state file for a while. */
	const readStateIfThere = async (id: string): Promise<HostSandboxState | undefined> => {
		try {
			return await readState(id)
		} catch (error) {
			if (hasErrorCode(error, 'ENOENT')) return undefined
			throw error
		}
	}
	const writeState = (id: string, state: HostSandboxState) => writeFile(stateFile(id), JSON.stringify(state))

	const remove = async (id: string): Promise<void> => {
		if (existsSync(stateFile(id))) {
			for (const pid of (await readState(id)).pids) sendToProcessGroup(pid, 'SIGKILL')
		}
		// A killed process can still write a file while it goes, which fails one rm with ENOTEMPTY.
		await rm(path.join(root, id), { recursive: true, force: true, maxRetries: 5 })
		running.delete(id)
	}

	const open = (id: string): Sandbox => {
		running.add(id)
		const files = path.join(root, id, 'files')
		const map = (value: string) => value.replaceAll(hostSandboxRoot, `${files}/`)
		const mapOptions = (options: ExecOptions): ExecOptions => ({
			abortSignal: options.abortSignal,
			workingDirectory: options.workingDirectory === undefined ? undefined : map(options.workingDirectory),
			environment: Object.fromEntries(Object.entries(options.environment ?? {}).map(([key, value]) => [key, map(value)])),
		})
		return {
			id,
			exec: (command, options) => execOnHost([map(command[0]), ...command.slice(1).map(map)], mapOptions(options)),
			async startInBackground(command: Command, options: StartInBackgroundOptions) {
				options.abortSignal.throwIfAborted()
				const mapped = mapOptions(options)
				const log = openSync(map(options.logFile ?? '/dev/null'), 'a')
				const [program, ...commandArguments] = command.map(map)
				const child = spawn(program ?? 'false', commandArguments, {
					cwd: mapped.workingDirectory,
					env: { ...process.env, ...mapped.environment },
					detached: true,
					stdio: ['ignore', log, log],
				})
				closeSync(log)
				child.unref()
				await new Promise<void>((resolve, reject) => {
					child.once('spawn', resolve)
					child.once('error', reject)
				})
				if (child.pid === undefined) throw new Error(`Starting ${program} failed.`)
				const state = await readState(id)
				await writeState(id, { ...state, pids: [...state.pids, child.pid] })
			},
			readFile: (file, abortSignal) => readFile(map(file), { encoding: 'utf8', signal: abortSignal }),
			async writeFile(file, content, abortSignal) {
				// Like the real backends: the parent folder has to be there.
				const target = map(file)
				await writeFile(`${target}.tmp`, content, { signal: abortSignal })
				await rename(`${target}.tmp`, target)
			},
			async pause(abortSignal) {
				abortSignal.throwIfAborted()
				const state = await readState(id)
				for (const pid of state.pids) sendToProcessGroup(pid, 'SIGSTOP')
				await writeState(id, { ...state, state: 'paused' })
				running.delete(id)
				return { backend: 'gvisor', id, specification: state.specification } satisfies PausedSandbox
			},
			async destroy() {
				await remove(id)
			},
		}
	}

	return {
		name: 'gvisor',
		root,
		async create(specification, abortSignal) {
			abortSignal.throwIfAborted()
			if (closed) throw new Error('This sandbox backend is closed.')
			if (isBuiltImage(specification.image) && !images.has(specification.image)) {
				throw new Error(`The image ${specification.image} was never imported here.`)
			}
			const id = `mesh-flow-${randomBytes(6).toString('hex')}`
			await mkdir(path.join(root, id, 'files'), { recursive: true })
			await writeState(id, { state: 'running', pids: [], specification })
			return open(id)
		},
		async resume(paused, abortSignal) {
			abortSignal.throwIfAborted()
			const state = await readState(paused.id)
			for (const pid of state.pids) sendToProcessGroup(pid, 'SIGCONT')
			await writeState(paused.id, { ...state, state: 'running' })
			return open(paused.id)
		},
		async list(): Promise<HeldSandbox[]> {
			const ids = existsSync(root) ? await readdir(root) : []
			const held = await Promise.all(ids.map(async (id) => ({ id, state: (await readStateIfThere(id))?.state })))
			return held.flatMap(({ id, state }) => (state === undefined ? [] : [{ id, state }]))
		},
		remove: (id) => remove(id),
		async importImage(_archive, reference, abortSignal) {
			abortSignal.throwIfAborted()
			images.add(reference)
		},
		async hasImage(reference, abortSignal) {
			abortSignal.throwIfAborted()
			return images.has(reference)
		},
		async buildImage({ archive, abortSignal }) {
			abortSignal.throwIfAborted()
			await writeFile(archive, '')
		},
		async builtImages(abortSignal) {
			abortSignal.throwIfAborted()
			return [...images]
		},
		async removeImage(reference, abortSignal) {
			abortSignal.throwIfAborted()
			images.delete(reference)
		},
		async close() {
			closed = true
			await Promise.all([...running].map((id) => remove(id)))
		},
	}
}

/** Whether a process still runs. A zombie, killed but not reaped by its parent, doesn't. Linux only. */
export function isAlive(pid: number): boolean {
	try {
		const state = readFileSync(`/proc/${String(pid)}/stat`, 'utf8').split(' ')[2]
		return state !== 'Z' && state !== 'X'
	} catch {
		return false
	}
}

/** The pids of a host sandbox's background processes, read from its state on disk. */
export async function pidsOf(root: string, id: string): Promise<readonly number[]> {
	return HostSandboxState.parse(JSON.parse(await readFile(path.join(root, id, 'state.json'), 'utf8'))).pids
}

/** Sends `processSignal` to the process group led by `pid`, if it is still there. */
function sendToProcessGroup(pid: number, processSignal: NodeJS.Signals): void {
	try {
		process.kill(-pid, processSignal)
	} catch {
		// Gone already.
	}
}

function execOnHost(command: Command, options: ExecOptions): Promise<ExecResult> {
	const [program, ...commandArguments] = command
	return new Promise((resolve, reject) => {
		execFile(
			program,
			commandArguments,
			{ cwd: options.workingDirectory, env: { ...process.env, ...options.environment }, signal: options.abortSignal },
			(error, stdout, stderr) => {
				if (error && typeof error.code !== 'number') reject(error)
				else resolve({ exitCode: typeof error?.code === 'number' ? error.code : 0, stdout, stderr })
			},
		)
	})
}
