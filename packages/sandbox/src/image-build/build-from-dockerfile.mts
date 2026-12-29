import path from 'node:path'
import {
	copySourcePath,
	isCopyPattern,
	leavesBuildContext,
	writeOciArchive,
	type Dockerfile,
	type DockerfileStep,
	type ImageStart,
} from '@mesh-flow/sandbox-image'
import { messageOf } from '../message-of.mts'
import { scriptName, shell } from './build-shell.mts'
import { resolveUser, rootUser, type BuildUser } from './build-user.mts'
import { expandVariables } from './expand-variables.mts'

/** Where a build sandbox has the build context, read-only, for a `COPY` to take files from. */
export const buildContextMount = '/.mesh-flow-build-context'

/** Where a build sandbox has a writable folder of the host's, which the packed root filesystem goes into. */
export const buildOutputMount = '/.mesh-flow-build-output'

/** Where a build sandbox has the forwarder, mounted read-only. */
export const forwarderMount = '/.mesh-flow-build-forwarder'

/** Where a build sandbox has the folder of the build proxy's Unix socket, which the forwarder forwards to. */
export const proxySocketMount = '/.mesh-flow-build-proxy'

/** The packed root filesystem, in {@link buildOutputMount}. */
const layerFile = 'layer.tar'

/** A command a build runs in the root filesystem of the image it builds. */
export interface BuildCommand extends BuildUser {
	readonly command: readonly string[]
	readonly environment: Readonly<Record<string, string>>
	readonly workingDirectory: string
	/** Whether it reaches the network: a `RUN` does, so it can install software. */
	readonly network: boolean
}

/**
 * A sandbox of the Dockerfile's base image that a build runs its steps in, one after another, with
 * the build context at {@link buildContextMount} and {@link BuildSandbox.outputFolder} at {@link buildOutputMount}.
 */
export interface BuildSandbox {
	/** What the base image's config says a process starts with: its user is where the steps start. */
	readonly base: ImageStart
	/** Runs a command in the sandbox. Throws when it exits non-zero, with the end of what it wrote. */
	readonly run: (command: BuildCommand, abortSignal: AbortSignal) => Promise<{ readonly output: string }>
	/**
	 * Undoes what the backend changed in the root filesystem for the build, such as `/etc/resolv.conf`,
	 * and takes away its own files, before it's packed.
	 */
	readonly beforePack: (abortSignal: AbortSignal) => Promise<void>
	/** The host folder at {@link buildOutputMount}. */
	readonly outputFolder: string
}

/** What {@link buildFromDockerfile} works on. */
export interface BuildFromDockerfileOptions {
	readonly dockerfile: Dockerfile
	readonly sandbox: BuildSandbox
	/** The OCI archive to write. */
	readonly archive: string
	readonly log: (line: string) => void
	readonly abortSignal: AbortSignal
}

/** What the steps so far left for the next one, and for the image once they're all done. */
interface BuildState {
	readonly environment: ReadonlyMap<string, string>
	readonly buildArguments: ReadonlyMap<string, string>
	readonly workingDirectory: string
	/** The last `USER`, as it was written and as numbers, if there was one. */
	readonly user: (BuildUser & { readonly text: string }) | undefined
}

/** What a step runs in, besides the state the steps before it left. */
interface StepContext {
	readonly sandbox: BuildSandbox
	readonly log: (line: string) => void
	readonly abortSignal: AbortSignal
}

/**
 * Builds a Dockerfile in the subset `readDockerfile` takes, without Docker: each `RUN`, and
 * each `COPY` from the build context, runs as a command in the root filesystem, and `ENV`, `ARG`,
 * `WORKDIR` and `USER` change what the commands after them run with, as they do in a Docker build.
 * The result is packed as an OCI archive with the environment, working directory and user it ends with.
 */
export async function buildFromDockerfile(options: BuildFromDockerfileOptions): Promise<void> {
	const { dockerfile, sandbox, log, abortSignal } = options
	const baseUser = sandbox.base.user
	let state: BuildState = {
		environment: new Map(sandbox.base.environment.map(splitEntry)),
		buildArguments: new Map(),
		workingDirectory: sandbox.base.workingDirectory,
		user: undefined,
	}
	// As Docker does: the steps run as the base image's user, and the image keeps it, until a USER.
	if (baseUser !== undefined) state = await applyStep(state, { kind: 'user', user: baseUser, line: 0 }, { sandbox, log, abortSignal })
	for (const [index, step] of dockerfile.steps.entries()) {
		abortSignal.throwIfAborted()
		log(`Step ${String(index + 1)} of ${String(dockerfile.steps.length)}: line ${String(step.line)}, ${step.kind.toUpperCase()}`)
		try {
			state = await applyStep(state, step, { sandbox, log, abortSignal })
		} catch (error) {
			// What a step's tool throws on an abort says less than why the build was aborted.
			if (abortSignal.aborted) throw abortSignal.reason
			throw new Error(`Line ${String(step.line)} of the Dockerfile failed: ${messageOf(error)}`, {
				cause: error,
			})
		}
	}

	log('Packing the image.')
	await sandbox.beforePack(abortSignal)
	await sandbox.run(
		{ command: ['tar', ...packArguments], environment: {}, workingDirectory: '/', ...rootUser, network: false },
		abortSignal,
	)
	await writeOciArchive({
		layer: path.join(sandbox.outputFolder, layerFile),
		environment: [...state.environment].map(([name, value]) => `${name}=${value}`),
		workingDirectory: state.workingDirectory,
		...(state.user === undefined ? {} : { user: state.user.text }),
		archive: options.archive,
		abortSignal,
	})
}

/** The variables a step sees: the build arguments so far, and the environment over them. */
function variablesOf(state: BuildState): Record<string, string> {
	return { ...Object.fromEntries(state.buildArguments), ...Object.fromEntries(state.environment) }
}

/** Runs `step`, and gives the state it leaves for the steps after it. */
async function applyStep(state: BuildState, step: DockerfileStep, context: StepContext): Promise<BuildState> {
	const { sandbox, log, abortSignal } = context
	const run = (command: readonly string[], user: BuildUser, network: boolean) =>
		sandbox.run({ command, environment: variablesOf(state), workingDirectory: state.workingDirectory, ...user, network }, abortSignal)
	const expand = (text: string) => expandVariables(text, variablesOf(state))
	switch (step.kind) {
		case 'run': {
			const command = typeof step.command === 'string' ? [...shell, step.command] : step.command
			const { output } = await run(command, state.user ?? rootUser, true)
			for (const line of output.trimEnd().split('\n')) if (line !== '') log(line)
			return state
		}
		case 'copy': {
			const destination = path.posix.resolve(state.workingDirectory, step.destination)
			const intoFolder = step.sources.length > 1 || step.destination.endsWith('/') || step.sources.some(isCopyPattern)
			const sources = step.sources.map(contextPath)
			await run([...shell, copyScript, scriptName, intoFolder ? 'folder' : 'path', destination, ...sources], rootUser, false)
			return state
		}
		case 'workdir': {
			const nextWorkingDirectory = path.posix.resolve(state.workingDirectory, expand(step.path))
			// From where it is now: the new one may not be there yet.
			await run(['mkdir', '-p', nextWorkingDirectory], rootUser, false)
			return { ...state, workingDirectory: nextWorkingDirectory }
		}
		case 'user': {
			const text = expand(step.user)
			const user = await resolveUser(text, (command) => run(command, rootUser, false), abortSignal)
			return { ...state, user: { text, ...user } }
		}
		case 'env': {
			const environment = new Map(state.environment)
			for (const [name, value] of Object.entries(step.variables)) environment.set(name, expand(value))
			return { ...state, environment }
		}
		case 'arg': {
			// No build arguments are passed in, so an ARG is its default, and only the steps after it see it.
			const buildArguments = new Map(state.buildArguments)
			buildArguments.set(step.name, step.defaultValue === undefined ? '' : expand(step.defaultValue))
			return { ...state, buildArguments }
		}
		default: {
			const unknownStep: never = step
			throw new Error(`A build can't take a step like ${JSON.stringify(unknownStep)}.`)
		}
	}
}

/**
 * Where a `COPY` source is in the build context, relative to it. A source that leaves it is
 * refused, as a Docker build refuses it.
 */
function contextPath(source: string): string {
	const relative = copySourcePath(source)
	if (leavesBuildContext(relative)) throw new Error(`COPY ${source} leaves the build context.`)
	return relative === '' ? '.' : relative
}

/**
 * Copies files from the build context as `COPY` does: a folder's contents into the destination, a
 * file onto the destination, or into it when there are several sources, a pattern, or a destination
 * that ends in `/`. Takes `folder` or `path`, the destination, then the sources, which the shell
 * matches as patterns in the build context, also when a name has a space in it. Owned by root, as
 * a `COPY` without `--chown` makes them.
 */
const copyScript = `set -e
umask 022
# Patterns are matched, but no name is split at its spaces.
IFS=''
mode=$1
destination=$2
shift 2
for pattern in "$@"; do
	matched=no
	for source in ${buildContextMount}/$pattern; do
		[ -e "$source" ] || continue
		matched=yes
		if [ -d "$source" ]; then
			mkdir -p "$destination"
			cp -R "$source"/. "$destination"/
		elif [ "$mode" = folder ]; then
			mkdir -p "$destination"
			cp "$source" "$destination"/
		else
			mkdir -p "$(dirname "$destination")"
			cp "$source" "$destination"
		fi
	done
	if [ "$matched" = no ]; then
		echo "COPY $pattern matches no file that .dockerignore doesn't leave out." >&2
		exit 1
	fi
done`

/**
 * How GNU tar packs the sandbox's root filesystem into {@link layerFile}, with owners by number, and
 * without what the sandbox has mounted: the contents of `/proc`, `/sys` and `/dev`, and the build's own folders.
 */
const packArguments = [
	'-cf',
	`${buildOutputMount}/${layerFile}`,
	'--numeric-owner',
	`--exclude=.${buildContextMount}`,
	`--exclude=.${buildOutputMount}`,
	`--exclude=.${forwarderMount}`,
	`--exclude=.${proxySocketMount}`,
	'--exclude=./proc/*',
	'--exclude=./sys/*',
	'--exclude=./dev/*',
	'-C',
	'/',
	'.',
]

/** A `KEY=value` entry as its key and value. */
function splitEntry(entry: string): [string, string] {
	const separator = entry.indexOf('=')
	return separator === -1 ? [entry, ''] : [entry.slice(0, separator), entry.slice(separator + 1)]
}
