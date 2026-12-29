import { chmod, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { contextFileMode, contextFolderMode } from '@mesh-flow/sandbox-image'
import { hasErrorCode } from '../errors.mts'

/**
 * Gives what's in the unpacked build context the modes git keeps: they go in the image, and would
 * otherwise depend on the umask here and where the app was built.
 */
export async function setContextModes(contextFolder: string, abortSignal: AbortSignal): Promise<void> {
	const entries = await readdir(contextFolder, { recursive: true, withFileTypes: true }).catch((error: unknown) => {
		// A Dockerfile without a COPY has no context.
		if (hasErrorCode(error, 'ENOENT')) return []
		throw error
	})
	for (const entry of entries) {
		abortSignal.throwIfAborted()
		const absolute = path.join(entry.parentPath, entry.name)
		if (entry.isDirectory()) await chmod(absolute, contextFolderMode)
		else if (entry.isFile()) await chmod(absolute, contextFileMode((await stat(absolute)).mode))
	}
}
