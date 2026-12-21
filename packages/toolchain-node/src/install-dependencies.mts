import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { duration, tool, type Duration, type ToolContext } from '@mesh-flow/core'
import { z } from 'zod'
import { Directory } from './directory.mts'
import { writeInstallLog } from './install-log.mts'
import { resultOf, type InstallOutcome, type InstallResult } from './install-result.mts'
import type { NodeCheckout } from './node-checkout.mts'
import { runCommand } from './run-command.mts'

/** How `installDependencies` runs. */
export interface InstallOptions {
	/**
	 * Gives up after this long and reports the install as failed, for a lifecycle script that hangs,
	 * such as one waiting for input. An hour when left out; `'indefinite'` sets no limit.
	 */
	readonly timeout?: Duration | 'indefinite'
}

/** How long an install may take when `timeout` is left out. */
const defaultTimeout = duration.of('1h')

/** The parts of a `Duration`, which is what of one crosses into the tool's input. */
const DurationParts = z.object({
	days: z.number(),
	hours: z.number(),
	minutes: z.number(),
	seconds: z.number(),
	milliseconds: z.number(),
})

/** A command that installs. */
type Installer = readonly [string, ...string[]]

/** Lockfiles of package managers this doesn't run: installing with npm instead would ignore them. */
const notHandled = ['yarn.lock', 'bun.lock', 'bun.lockb'] as const

/** Without a lockfile: install, but don't write one into the checkout. */
const withoutLockfile: Installer = ['npm', 'install', '--no-package-lock', '--no-audit', '--no-fund']

/** `npm ci` for an npm lockfile. */
const npmClean: Installer = ['npm', 'ci', '--no-audit', '--no-fund']

/** A `packageManager` field that names pnpm, such as `pnpm@10.28.0+sha512.…`: the version, without the hash. */
const pnpmVersion = /^pnpm@([^+]+)/

/** The part of `package.json` that says which pnpm a checkout wants. */
const PackageManager = z.object({ packageManager: z.string().optional() })

/**
 * pnpm for a pnpm lockfile, at the version `packageManager` names, or the latest. It comes from the
 * npm registry through `npm exec`: Node.js ships no corepack from v25 on.
 */
async function pnpmInstaller(directory: string): Promise<Installer> {
	const version = pnpmVersion.exec((await packageManagerOf(directory)) ?? '')?.[1]
	const pnpm = version === undefined ? 'pnpm' : `pnpm@${version}`
	return ['npm', 'exec', '--yes', `--package=${pnpm}`, '--', 'pnpm', 'install', '--frozen-lockfile']
}

/** The checkout's `packageManager`, if its `package.json` names one. */
async function packageManagerOf(directory: string): Promise<string | undefined> {
	const text = await readFile(path.join(directory, 'package.json'), 'utf8')
	try {
		return PackageManager.safeParse(JSON.parse(text)).data?.packageManager
	} catch {
		// A package.json that doesn't parse fails the install itself, which reports it.
		return undefined
	}
}

/** The installer the checkout's lockfile asks for, looked for in this order. */
async function installerFor(directory: string): Promise<Installer> {
	if (await exists(directory, 'package-lock.json')) return npmClean
	if (await exists(directory, 'pnpm-lock.yaml')) return pnpmInstaller(directory)
	return withoutLockfile
}

/** The install as a tool, so a run's events show it. A rerun installs again, which a lockfile makes come out the same. */
const installTool = tool('nodeInstallDependencies', {
	description: 'Installs the npm dependencies of a checkout as its lockfile says',
	input: z.object({
		directory: Directory,
		timeout: z.union([z.literal('indefinite'), DurationParts]),
	}),
	action: async ({ directory, timeout }, { abortSignal }): Promise<InstallOutcome> => {
		if (!(await exists(directory, 'package.json')))
			return { state: 'nothing to install', detail: `${directory} has no package.json, so it has no npm dependencies.` }
		const unhandled = await firstPresent(directory, notHandled)
		if (unhandled !== undefined)
			return {
				state: 'not handled',
				detail: `${directory} has a ${unhandled}, which this sandbox can't install from, so its dependencies aren't installed.`,
			}
		const command = await installerFor(directory)
		const timeLimit = timeout === 'indefinite' ? undefined : duration(timeout)
		// The timer runs inside the sandbox, whose clock can jump across a pause; that's fine, since the
		// engine aborts the run before it pauses.
		const timedOut = timeLimit?.toAbortSignal()
		const result = await runCommand(command, {
			workingDirectory: directory,
			abortSignal: AbortSignal.any([abortSignal, ...(timedOut === undefined ? [] : [timedOut])]),
		})
		abortSignal.throwIfAborted()
		if (result.succeeded)
			return { state: 'installed', detail: `The npm dependencies of ${directory} are installed (${command.join(' ')}).` }
		const stopped = timedOut?.aborted === true ? `Stopped after ${String(timeLimit)}.\n` : ''
		const log = await writeInstallLog(directory, `${stopped}${result.output}`)
		return { state: 'failed', detail: `Installing the npm dependencies of ${directory} failed; the output is in ${log}.` }
	},
	describe: ({ directory }, { state }) => `${directory}: ${state}`,
})

/**
 * Installs a checkout's npm dependencies as its lockfile says: `npm ci` for `package-lock.json`,
 * pnpm for `pnpm-lock.yaml`, and `npm install` without writing a lockfile when there is none. Call
 * it before a developer starts, so it can run the tests from its first step: making sure the
 * dependencies are there is the workflow's job, and the agent may still add or change them itself.
 *
 * A failed install isn't the run's end, since a broken lockfile may be what the work is about: the
 * result says where the output is, in a file, so a prompt with the result in it stays the same on
 * a rerun. A checkout with a `yarn.lock` or a bun lockfile is reported as not handled. The checkout
 * is expected to ignore `node_modules`, since a push commits every change.
 *
 * Runs in the sandbox, with the npm of the sandbox's image; packages come from the registries the
 * sandbox lists, such as `npmRegistry`.
 *
 * @param checkout - The checkout to install: anything with a `directory`, such as a connector's checkout.
 * @param options - `timeout`: how long the install may take, an hour by default.
 * @param context - Leave it out in workflow code, where the run's signal stops the call. Pass the
 * context a tool's action got when you call this from a tool of your own.
 * @returns How it went, which renders as a sentence that says so in a prompt.
 * @throws With the stop's reason, when the run stops.
 *
 * @example Before the developer starts
 * ```ts
 * const dependencies = await node.installDependencies(repository)
 * await developer.loop`
 * 	Fix ${issue} in ${repository}.
 * 	${dependencies}
 * `
 * ```
 */
export async function installDependencies(
	checkout: NodeCheckout,
	options: InstallOptions = {},
	context?: ToolContext,
): Promise<InstallResult> {
	const timeout = options.timeout ?? defaultTimeout
	return resultOf(await installTool({ directory: checkout.directory, timeout }, context))
}

/** The first of `files` that is in `directory`. */
async function firstPresent<File extends string>(directory: string, files: readonly File[]): Promise<File | undefined> {
	for (const file of files) if (await exists(directory, file)) return file
	return undefined
}

function exists(directory: string, file: string): Promise<boolean> {
	return stat(path.join(directory, file)).then(
		() => true,
		() => false,
	)
}
