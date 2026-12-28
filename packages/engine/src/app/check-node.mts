import { duration } from '@mesh-flow/duration'
import type { SandboxBackend, SandboxSpecification } from '@mesh-flow/sandbox'
import { messageOf } from '../errors.mts'

/** How long removing the sandbox the check started may take, also once the check was cut short. */
const removeTimeout = duration.of('30s')

/** The oldest Node.js major a sandbox image may have: the runtime's own `engines`. */
const minimumNodeMajor = 26

/**
 * What's wrong with the Node.js in a sandbox from `specification`, or nothing when it's 26 or
 * newer: the app runs on the image's own `node`. Starts a sandbox to ask, and removes it again.
 */
export async function checkNode(
	backend: SandboxBackend,
	specification: SandboxSpecification,
	abortSignal: AbortSignal,
): Promise<string | undefined> {
	const sandbox = await backend.create(specification, abortSignal)
	try {
		const result = await sandbox.exec(['node', '--version'], { abortSignal }).catch((error: unknown) => {
			// A check cut short says nothing about the image.
			abortSignal.throwIfAborted()
			return messageOf(error)
		})
		if (typeof result === 'string') return `The sandbox image has no node to run the app with: ${result}`
		if (result.exitCode !== 0) return `The sandbox image has no node to run the app with: ${result.stderr.trim()}`
		const version = result.stdout.trim()
		const major = Number(/^v(\d+)\./.exec(version)?.[1] ?? 0)
		if (major < minimumNodeMajor) {
			return `The sandbox image has Node.js ${version}; the app needs ${String(minimumNodeMajor)} or newer.`
		}
		return undefined
	} finally {
		await sandbox.destroy(removeTimeout.toAbortSignal()).catch(() => undefined)
	}
}
