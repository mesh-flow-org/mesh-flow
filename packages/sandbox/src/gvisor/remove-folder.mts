import { chmod, lstat, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { hasErrorCode } from '../has-error-code.mts'

/** What the owner of a folder needs to list it and to change what's in it. */
export const ownerAccess = 0o700

/**
 * Removes a file or a folder with everything in it, also with folders in it that can't be written to,
 * which an image may hold and only root removes as they are. Removing what is gone is fine.
 */
export async function removeFolder(folder: string): Promise<void> {
	try {
		await rm(folder, { recursive: true, force: true })
	} catch (error) {
		if (!hasErrorCode(error, 'EACCES') && !hasErrorCode(error, 'EPERM')) throw error
		await makeTreeAccessible(folder)
		await rm(folder, { recursive: true, force: true })
	}
}

/** Gives the engine's user access to `folder` and each folder in it, without following a link. */
async function makeTreeAccessible(folder: string): Promise<void> {
	const status = await lstat(folder)
	if (!status.isDirectory()) return
	await chmod(folder, status.mode | ownerAccess)
	const entries = await readdir(folder, { withFileTypes: true })
	for (const entry of entries) if (entry.isDirectory()) await makeTreeAccessible(path.join(folder, entry.name))
}
