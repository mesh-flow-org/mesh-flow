import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { countedBytes, type CountedBytes } from './counted-bytes.mts'
import { digestPrefix } from './oci.mts'

/** Where the blob `digest` is in an OCI image layout, from the layout's root. */
export function ociBlobPath(digest: string): string {
	return path.join('blobs', 'sha256', digest.slice(digestPrefix.length))
}

/**
 * The digest of `file`, as an OCI layout names a blob by: `sha256:` and the hex of its SHA-256.
 * With `counted`, reading the file reports as that task.
 */
export async function fileDigest(file: string, abortSignal: AbortSignal, counted?: CountedBytes): Promise<string> {
	const hash = createHash('sha256')
	if (counted === undefined) await pipeline(createReadStream(file), hash, { signal: abortSignal })
	else await pipeline(createReadStream(file), countedBytes(counted), hash, { signal: abortSignal })
	return `${digestPrefix}${hash.digest('hex')}`
}
