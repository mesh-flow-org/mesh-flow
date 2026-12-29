import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { digestPrefix } from './oci.mts'

/** Where the blob `digest` is in an OCI image layout, from the layout's root. */
export function ociBlobPath(digest: string): string {
	return path.join('blobs', 'sha256', digest.slice(digestPrefix.length))
}

/** The digest of `file`, as an OCI layout names a blob by: `sha256:` and the hex of its SHA-256. */
export async function fileDigest(file: string, abortSignal: AbortSignal): Promise<string> {
	const hash = createHash('sha256')
	await pipeline(createReadStream(file), hash, { signal: abortSignal })
	return `${digestPrefix}${hash.digest('hex')}`
}
