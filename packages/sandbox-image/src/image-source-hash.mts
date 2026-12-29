import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import type { ContextFile } from './build-context.mts'

/**
 * The SHA-256, in hex, of what an image is built from: the Dockerfile as written and each file of
 * the build context, with its path and permission bits. The same Dockerfile and files give the same
 * hash on any machine, so an unchanged source is never built twice.
 */
export async function imageSourceHash(dockerfileText: string, files: readonly ContextFile[], abortSignal: AbortSignal): Promise<string> {
	const hash = createHash('sha256')
	hash.update(`Dockerfile\n${dockerfileText}\n`)
	for (const file of files) {
		// Read as a stream: a file may be too large to hold.
		const contentHash = createHash('sha256')
		await pipeline(createReadStream(file.absolute), contentHash, { signal: abortSignal })
		// As JSON, so no file name, whatever it holds, can make two different sources read the same.
		hash.update(`${JSON.stringify([file.relative, file.mode.toString(8), contentHash.digest('hex')])}\n`)
	}
	return hash.digest('hex')
}
