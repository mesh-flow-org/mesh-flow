import { duration } from '@mesh-flow/duration'
import type { Command, SandboxBackend, SandboxSpecification } from '@mesh-flow/sandbox'
import type { SandboxLayout } from '../engine/sandbox-layout.mts'
import { messageOf } from '../errors.mts'

/** How long destroying the sandbox the check started may take, also once the check was cut short. */
const destroyTimeout = duration.of('30s')

/** The oldest Node.js major a sandbox image may have: the runtime's own `engines`. */
const minimumNodeMajor = 26

/** The exit code a check command gets when it couldn't run at all, which no process exits with. */
const couldNotRun = -1

/**
 * Makes the folders it's given and checks it can write in them, as the engine does when a run
 * starts. Run by the image's own `node`, which the check found first, so it needs no shell.
 */
const writableFoldersScript = `const { accessSync, constants, mkdirSync } = require('node:fs')
for (const folder of process.argv.slice(1)) {
	mkdirSync(folder, { recursive: true })
	accessSync(folder, constants.W_OK)
}`

/**
 * What's wrong with a sandbox from `specification`, or nothing: the app runs on the image's own
 * `node`, which has to be 26 or newer, and the engine puts the app and its mailbox where `layout`
 * says, as the user the image starts as. Starts a sandbox to ask, and destroys it again.
 */
export async function checkSandboxImage(
	backend: SandboxBackend,
	specification: SandboxSpecification,
	layout: SandboxLayout,
	abortSignal: AbortSignal,
): Promise<string | undefined> {
	const sandbox = await backend.create(specification, abortSignal)
	const exec = (command: Command) =>
		sandbox.exec(command, { abortSignal }).catch((error: unknown) => {
			// A check cut short says nothing about the image.
			abortSignal.throwIfAborted()
			return { exitCode: couldNotRun, stdout: '', stderr: messageOf(error) }
		})
	try {
		const result = await exec(['node', '--version'])
		if (result.exitCode !== 0) return `The sandbox image has no node to run the app with: ${result.stderr.trim()}`
		const version = result.stdout.trim()
		const major = Number(/^v(\d+)\./.exec(version)?.[1] ?? 0)
		if (major < minimumNodeMajor) {
			return `The sandbox image has Node.js ${version}; the app needs ${String(minimumNodeMajor)} or newer.`
		}
		const folders = await exec(['node', '-e', writableFoldersScript, layout.app, layout.mailbox])
		if (folders.exitCode !== 0) {
			return `The sandbox image's user can't write ${layout.app} and ${layout.mailbox}, where the engine puts the app: the base image or a USER line set that user, so end the Dockerfile with USER root.`
		}
		return undefined
	} finally {
		await sandbox.destroy(destroyTimeout.toAbortSignal()).catch(() => undefined)
	}
}
