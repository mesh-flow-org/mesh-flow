import path from 'node:path'
import {
	copyPatternMatches,
	copySourcePath,
	expandDockerfileValue,
	followFileGrowth,
	followTask,
	isCopyPattern,
	leavesBuildContext,
	noProgress,
	writeOciArchive,
	type Dockerfile,
	type DockerfileStep,
	type ImageStart,
	type ProgressListener,
} from '@mesh-flow/sandbox-image'
import { messageOf } from '../message-of.mts'
import { afterRunScript } from './after-run-script.mts'
import { buildContextMount, buildOutputMount, forwarderMount, proxySocketMount } from './build-mounts.mts'
import { scriptName, shell } from './build-shell.mts'
import { resolveUser, rootUser, type BuildUser } from './build-user.mts'
import { copyIntoFolder, copyOntoPath, copyScript } from './copy-script.mts'
import { platformArguments } from './platform-arguments.mts'
import { rootfsBytes } from './rootfs-bytes.mts'
import { workdirScript } from './workdir-script.mts'

/** The line a step from the base image's config is on: it's on none of the Dockerfile's. */
const baseImageLine = 0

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
	/** The host folder at {@link buildOutputMount}. */
	readonly outputFolder: string
	/** The backend's own folders in the sandbox's root, as absolute paths: it writes there as it runs, and the image goes without them. */
	readonly backendFolders: readonly string[]
}

/** What each step runs in, besides the state the steps before it left. */
interface StepContext {
	readonly sandbox: BuildSandbox
	/** The build context on the host, the folder the sandbox has at {@link buildContextMount}, where a `COPY` pattern is matched. */
	readonly context: string
	readonly log: (line: string) => void
	readonly abortSignal: AbortSignal
}

/** What {@link buildFromDockerfile} works on. */
export interface BuildFromDockerfileOptions extends StepContext {
	readonly dockerfile: Dockerfile
	/** The OCI archive to write. */
	readonly archive: string
	/** Hears how far packing the image has come. Default: nothing hears it. */
	readonly progress?: ProgressListener
}

/** What the steps so far left for the next one, and for the image once they're all done. */
interface BuildState {
	readonly environment: ReadonlyMap<string, string>
	readonly buildArguments: ReadonlyMap<string, string>
	readonly workingDirectory: string
	/** The last `USER`, as it was written and as numbers, if there was one. */
	readonly user: (BuildUser & { readonly text: string }) | undefined
}

/**
 * Builds a Dockerfile in the subset `readDockerfile` takes: each `RUN`, and each `COPY` from the
 * build context, runs as a command in the root filesystem, and `ENV`, `ARG`, `WORKDIR` and `USER`
 * change what the commands after them run with, as they do in a Docker build.
 * The result is packed as an OCI archive with the environment, working directory and user it ends with.
 */
export async function buildFromDockerfile(options: BuildFromDockerfileOptions): Promise<void> {
	const { dockerfile, sandbox, log, abortSignal } = options
	const progress = options.progress ?? noProgress
	const baseUser = sandbox.base.user
	let state: BuildState = {
		environment: new Map(sandbox.base.environment.map(splitEntry)),
		buildArguments: new Map(),
		workingDirectory: sandbox.base.workingDirectory,
		user: undefined,
	}
	// As Docker does: the steps run as the base image's user, and the image keeps it, until a USER.
	if (baseUser !== undefined) state = await applyStep(state, { kind: 'user', user: baseUser, line: baseImageLine }, options)
	for (const [index, step] of dockerfile.steps.entries()) {
		abortSignal.throwIfAborted()
		log(`Step ${String(index + 1)} of ${String(dockerfile.steps.length)}: line ${String(step.line)}, ${step.kind.toUpperCase()}`)
		try {
			state = await applyStep(state, step, options)
		} catch (error) {
			// What a step's tool throws on an abort says less than why the build was aborted.
			if (abortSignal.aborted) throw abortSignal.reason
			throw new Error(`Line ${String(step.line)} of the Dockerfile failed: ${messageOf(error)}`, {
				cause: error,
			})
		}
	}

	log('Packing the image.')
	// Counting can take a while on a big image too, so it's a task of its own.
	const totalBytes = await followTask({
		task: 'Sizing the root filesystem',
		work: rootfsBytes(sandbox, [...buildMounts, ...sandbox.backendFolders], abortSignal),
		progress,
		abortSignal,
	})
	await followFileGrowth({
		file: path.join(sandbox.outputFolder, layerFile),
		task: 'Packing the root filesystem',
		...(totalBytes === undefined ? {} : { totalBytes }),
		work: sandbox.run(
			{
				command: ['tar', ...sandbox.backendFolders.map(leftOut), ...packArguments],
				environment: {},
				workingDirectory: '/',
				...rootUser,
				network: false,
			},
			abortSignal,
		),
		progress,
		abortSignal,
	})
	await writeOciArchive({
		layer: path.join(sandbox.outputFolder, layerFile),
		environment: [...state.environment].map(([name, value]) => `${name}=${value}`),
		workingDirectory: state.workingDirectory,
		...(state.user === undefined ? {} : { user: state.user.text }),
		archive: options.archive,
		progress,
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
	const run = (command: readonly string[], options: Pick<BuildCommand, 'workingDirectory' | 'network' | keyof BuildUser>) =>
		sandbox.run({ command, environment: variablesOf(state), ...options }, abortSignal)
	// In the root folder: a RUN may have removed the working directory, and no command starts in one that's gone.
	const runOwn = (command: readonly string[]) => run(command, { workingDirectory: '/', ...rootUser, network: false })
	const expand = (text: string) => expandDockerfileValue(text, variablesOf(state))
	switch (step.kind) {
		case 'run': {
			const command = typeof step.command === 'string' ? [...shell, step.command] : step.command
			const { output } = await run(command, {
				workingDirectory: state.workingDirectory,
				...(state.user ?? rootUser),
				network: true,
			})
			for (const line of output.trimEnd().split('\n')) if (line !== '') log(line)
			await runOwn([...shell, afterRunScript, scriptName, state.workingDirectory])
			return state
		}
		case 'copy': {
			const destination = path.posix.resolve(state.workingDirectory, step.destination)
			const sources = await copySources(step.sources, context)
			const intoFolder = sources.length > 1 || step.destination.endsWith('/')
			await runOwn([...shell, copyScript, scriptName, intoFolder ? copyIntoFolder : copyOntoPath, destination, ...sources])
			return state
		}
		case 'workdir': {
			const nextWorkingDirectory = path.posix.resolve(state.workingDirectory, expand(step.path))
			const { userId, groupId } = state.user ?? rootUser
			await runOwn([...shell, workdirScript, scriptName, nextWorkingDirectory, String(userId), String(groupId)])
			return { ...state, workingDirectory: nextWorkingDirectory }
		}
		case 'user': {
			const text = expand(step.user)
			const user = await resolveUser(text, runOwn, abortSignal)
			return { ...state, user: { text, ...user } }
		}
		case 'env': {
			const environment = new Map(state.environment)
			for (const [name, value] of Object.entries(step.variables)) environment.set(name, expand(value))
			return { ...state, environment }
		}
		case 'arg': {
			// No build arguments are passed in, so an ARG is its default, and only the steps after it see
			// it; one without a default stays as it was, but for those a build gives a value itself.
			const value = step.defaultValue === undefined ? platformArguments().get(step.name) : expand(step.defaultValue)
			if (value === undefined) return state
			return { ...state, buildArguments: new Map([...state.buildArguments, [step.name, value]]) }
		}
		default: {
			const unknownStep: never = step
			throw new Error(`A build can't take a step like ${JSON.stringify(unknownStep)}.`)
		}
	}
}

/**
 * What a `COPY` takes, as paths in the build context: a path as it is, and what a pattern matches,
 * matched on the host as Docker matches it, names that start with a `.` too. A source that leaves the
 * context, or a pattern that matches nothing, is refused, as a Docker build refuses it.
 */
async function copySources(sources: readonly string[], context: StepContext): Promise<string[]> {
	const paths: string[] = []
	for (const source of sources) {
		const relative = copySourcePath(source)
		if (leavesBuildContext(relative)) throw new Error(`COPY ${source} leaves the build context.`)
		if (!isCopyPattern(relative)) {
			paths.push(relative === '' ? '.' : relative)
			continue
		}
		const matches = await copyPatternMatches(context.context, source, context.abortSignal)
		if (matches.length === 0) throw new Error(`COPY ${source} matches no file that .dockerignore doesn't leave out.`)
		paths.push(...matches)
	}
	return paths
}

/** The build's own mounts, which the image goes without. */
const buildMounts = [buildContextMount, buildOutputMount, forwarderMount, proxySocketMount]

/**
 * How GNU tar packs the sandbox's root filesystem into {@link layerFile}, with owners by number, and
 * without what the sandbox has mounted: the contents of `/proc`, `/sys` and `/dev`, and the build's own folders.
 */
const packArguments = [
	'-cf',
	`${buildOutputMount}/${layerFile}`,
	'--numeric-owner',
	...buildMounts.map(leftOut),
	'--exclude=./proc/*',
	'--exclude=./sys/*',
	'--exclude=./dev/*',
	'-C',
	'/',
	'.',
]

/** The argument with which GNU tar leaves out `folder`, an absolute path, when it packs the root folder. */
function leftOut(folder: string): string {
	return `--exclude=.${folder}`
}

/** A `KEY=value` entry as its key and value. */
function splitEntry(entry: string): [string, string] {
	const separator = entry.indexOf('=')
	return separator === -1 ? [entry, ''] : [entry.slice(0, separator), entry.slice(separator + 1)]
}
