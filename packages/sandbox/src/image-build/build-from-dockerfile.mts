import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { readDockerfile, writeOciArchive, type Dockerfile, type DockerfileStep } from '@mesh-flow/sandbox-image'

/** Where a build sandbox has the build context, read-only, for a `COPY` to take files from. */
export const buildContextMount = '/.mesh-flow-build-context'

/** Where a build sandbox has a writable folder of the host's, which the packed root filesystem goes into. */
export const buildOutputMount = '/.mesh-flow-build-output'

/** The packed root filesystem, in {@link buildOutputMount}. */
const layerFile = 'layer.tar'

/** A command a build runs in the root filesystem of the image it builds. */
export interface BuildCommand {
	readonly command: readonly string[]
	readonly environment: Readonly<Record<string, string>>
	readonly workingDirectory: string
	readonly uid: number
	readonly gid: number
	/** Whether it reaches the network: a `RUN` does, so it can install software. */
	readonly network: boolean
}

/**
 * A sandbox of the Dockerfile's base image that a build runs its steps in, one after another, with
 * the build context at {@link buildContextMount} and {@link BuildSandbox.output} at {@link buildOutputMount}.
 */
export interface BuildSandbox {
	/** What the base image's config says a process starts with. */
	readonly base: { readonly environment: readonly string[]; readonly workingDirectory: string }
	/** Runs a command in the sandbox. Throws when it exits non-zero, with the end of what it wrote. */
	readonly run: (command: BuildCommand, abortSignal: AbortSignal) => Promise<{ readonly output: string }>
	/** Undoes what the backend changed in the root filesystem for the build, such as `/etc/resolv.conf`, before it's packed. */
	readonly beforePack: (abortSignal: AbortSignal) => Promise<void>
	/** The host folder at {@link buildOutputMount}. */
	readonly output: string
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

const root = { uid: 0, gid: 0 }

/**
 * Builds a Dockerfile in the subset `readDockerfile` takes, without Docker or Podman: each `RUN`, and
 * each `COPY` from the build context, runs as a command in the root filesystem, and `ENV`, `ARG`,
 * `WORKDIR` and `USER` change what the commands after them run with, as they do in a Docker build.
 * The result is packed as an OCI archive with the environment, working directory and user it ends with.
 */
export async function buildFromDockerfile(options: BuildFromDockerfileOptions): Promise<void> {
	const { dockerfile, sandbox, log, abortSignal } = options
	const { run } = sandbox
	const environment = new Map(sandbox.base.environment.map(splitEntry))
	const buildArguments = new Map<string, string>()
	let workingDirectory = sandbox.base.workingDirectory === '' ? '/' : sandbox.base.workingDirectory
	let user: { readonly text: string; readonly uid: number; readonly gid: number } | undefined
	const expand = (text: string) => expandVariables(text, { ...Object.fromEntries(buildArguments), ...Object.fromEntries(environment) })
	const runAs = (command: Omit<BuildCommand, 'environment' | 'workingDirectory'>) =>
		run(
			{ ...command, environment: { ...Object.fromEntries(buildArguments), ...Object.fromEntries(environment) }, workingDirectory },
			abortSignal,
		)
	const take = async (step: DockerfileStep) => {
		switch (step.kind) {
			case 'run': {
				const command = typeof step.command === 'string' ? ['/bin/sh', '-c', step.command] : [...step.command]
				const { output } = await runAs({ command, ...(user ?? root), network: true })
				for (const line of output.trimEnd().split('\n')) if (line !== '') log(line)
				return
			}
			case 'copy': {
				const destination = path.posix.resolve(workingDirectory, step.destination)
				const intoFolder = step.sources.length > 1 || step.destination.endsWith('/') || step.sources.some(hasPattern)
				const sources = step.sources.map((source) => source.replace(/^(\.\/)+/, '').replace(/^\/+/, '') || '.')
				const command = ['/bin/sh', '-c', copyScript, 'copy', intoFolder ? 'folder' : 'path', destination, ...sources]
				await runAs({ command, ...root, network: false })
				return
			}
			case 'workdir': {
				const next = path.posix.resolve(workingDirectory, expand(step.path))
				// From where it is now: the new one may not be there yet.
				await runAs({ command: ['mkdir', '-p', next], ...root, network: false })
				workingDirectory = next
				return
			}
			case 'user': {
				const text = expand(step.user)
				user = { text, ...(await resolveUser(text, (command) => runAs({ command, ...root, network: false }))) }
				return
			}
			case 'env': {
				for (const [name, value] of Object.entries(step.variables)) environment.set(name, expand(value))
				return
			}
			case 'arg': {
				// No build arguments are passed in, so an ARG is its default, and only the steps after it see it.
				buildArguments.set(step.name, step.defaultValue === undefined ? '' : expand(step.defaultValue))
				return
			}
		}
	}

	for (const [index, step] of dockerfile.steps.entries()) {
		abortSignal.throwIfAborted()
		log(`Step ${String(index + 1)} of ${String(dockerfile.steps.length)}: line ${String(step.line)}, ${step.kind.toUpperCase()}`)
		try {
			await take(step)
		} catch (error) {
			// What a step's tool throws on an abort says less than why the build was aborted.
			if (abortSignal.aborted) throw abortSignal.reason
			throw new Error(`Line ${String(step.line)} of the Dockerfile failed: ${error instanceof Error ? error.message : String(error)}`, {
				cause: error,
			})
		}
	}

	log('Packing the image.')
	await sandbox.beforePack(abortSignal)
	await run({ command: ['tar', ...packArguments], environment: {}, workingDirectory: '/', ...root, network: false }, abortSignal)
	await writeOciArchive({
		layer: path.join(sandbox.output, layerFile),
		environment: [...environment].map(([name, value]) => `${name}=${value}`),
		workingDirectory,
		...(user === undefined ? {} : { user: user.text }),
		archive: options.archive,
		abortSignal,
	})
}

/**
 * Copies files from the build context as `COPY` does: a folder's contents into the destination, a
 * file onto the destination, or into it when there are several sources, a pattern, or a destination
 * that ends in `/`. Takes `folder` or `path`, the destination, then the sources, which the shell
 * matches as patterns in the build context. Owned by root, as a `COPY` without `--chown` makes them.
 */
const copyScript = `set -e
umask 022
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
		echo "COPY $pattern matches no file in the build context." >&2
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
	'--exclude=./proc/*',
	'--exclude=./sys/*',
	'--exclude=./dev/*',
	'-C',
	'/',
	'.',
]

/** Whether a `COPY` source is a pattern rather than one path. */
function hasPattern(source: string): boolean {
	return /[*?[]/.test(source)
}

/** A `KEY=value` entry as its key and value. */
function splitEntry(entry: string): [string, string] {
	const separator = entry.indexOf('=')
	return separator === -1 ? [entry, ''] : [entry.slice(0, separator), entry.slice(separator + 1)]
}

/** `$NAME` and `${NAME}` in `text` replaced with their values, and with nothing when there is none, as a Docker build does. */
export function expandVariables(text: string, variables: Readonly<Record<string, string>>): string {
	return text.replaceAll(/\\\$|\$\{(\w+)\}|\$(\w+)/g, (match, braced: string | undefined, bare: string | undefined) => {
		if (match === '\\$') return '$'
		const name = braced ?? bare ?? ''
		return Object.hasOwn(variables, name) ? (variables[name] ?? '') : ''
	})
}

/** The uid and gid a `USER` names, by number or looked up by name in the image. */
async function resolveUser(
	text: string,
	runAsRoot: (command: readonly string[]) => Promise<{ readonly output: string }>,
): Promise<{ readonly uid: number; readonly gid: number }> {
	const [name = '', group] = text.split(':')
	const lookUp = async (command: readonly string[], what: string) => {
		const { output } = await runAsRoot(command).catch(() => ({ output: '' }))
		const found = numberIn(output.trim())
		if (found === undefined) throw new Error(`USER ${text}: the image has no ${what}.`)
		return found
	}
	const uid = numberIn(name) ?? (await lookUp(['id', '-u', name], `user ${name}`))
	if (group !== undefined) {
		const gid =
			numberIn(group) ?? (await lookUp(['/bin/sh', '-c', 'grep "^$1:" /etc/group | cut -d: -f3', 'group', group], `group ${group}`))
		return { uid, gid }
	}
	// A uid without a user in the image has group 0, as in Docker.
	const gid = numberIn(name) === undefined ? await lookUp(['id', '-g', name], `user ${name}`) : await lookUpGroupOf(uid, runAsRoot)
	return { uid, gid }
}

/** The number `value` is, when it's only digits. */
function numberIn(value: string): number | undefined {
	return /^\d+$/.test(value) ? Number(value) : undefined
}

/** The primary group of a uid, or 0 when the image has no user of that uid. */
async function lookUpGroupOf(uid: number, runAsRoot: (command: readonly string[]) => Promise<{ readonly output: string }>) {
	const { output } = await runAsRoot(['/bin/sh', '-c', 'id -g "$1" 2>/dev/null || echo 0', 'group', String(uid)]).catch(() => ({
		output: '0',
	}))
	const gid = Number(output.trim())
	return Number.isInteger(gid) ? gid : 0
}

/** The Dockerfile at `file`, or an error with every line outside the subset. */
export async function readDockerfileAt(file: string, abortSignal: AbortSignal): Promise<Dockerfile> {
	const reading = readDockerfile(await readFile(file, { encoding: 'utf8', signal: abortSignal }))
	if (!reading.success) throw new Error(`The Dockerfile can't be built:\n${reading.problems.join('\n')}`)
	return reading.dockerfile
}
