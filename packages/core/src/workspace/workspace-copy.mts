import { chmod, cp, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import type { Mount } from '../mount/mount.mts'
import type { WorkspaceFile } from './workspace-file.mts'
import type { WorkspaceFolder } from './workspace-folder.mts'

/** The owner's write bit, which a copy of a read-only mount gets back. */
const ownerWrite = 0o200

/**
 * Copies a mount into the run's workspace, as a file or folder the agent may change: the mount
 * itself stays read only. A copy replaces what `target` held at the same paths, so a rerun copies
 * again.
 *
 * ```ts
 * const schemas = mount('../schemas')
 * const draft = await workspace.copy(schemas, workspace.folder('schemas'), abortSignal)
 *
 * await developer.loop`Update the schemas in ${draft} to the new API.`
 * ```
 *
 * @throws When a folder is copied to a file or a file to a folder, and outside a run.
 */
export async function copyMount<Target extends WorkspaceFile | WorkspaceFolder>(
	source: Mount,
	target: Target,
	abortSignal: AbortSignal,
): Promise<Target> {
	if (source.kind !== target.kind)
		throw new Error(`${source.path} is a ${source.kind}, so it can't be copied to the ${target.kind} ${target.path}.`)
	abortSignal.throwIfAborted()
	const location = target.location()
	const filter = () => {
		abortSignal.throwIfAborted()
		return true
	}
	await cp(source.path, location, { recursive: true, force: true, filter })
	await makeWritable(location, abortSignal)
	return target
}

/** Gives the owner write access to `location` and, for a folder, everything in it. */
async function makeWritable(location: string, abortSignal: AbortSignal): Promise<void> {
	const entries = (await stat(location)).isDirectory()
		? [location, ...(await readdir(location, { recursive: true })).map((name) => path.join(location, name))]
		: [location]
	for (const entry of entries) {
		abortSignal.throwIfAborted()
		await chmod(entry, (await stat(entry)).mode | ownerWrite)
	}
}
