import { randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { abortable } from '@mesh-flow/sandbox'
import * as tar from 'tar'
import { isInFolder } from './tarball-entry.mts'

/** Random bytes in a partial copy's name, so copies at the same time don't collide. */
const partialNameBytes = 6

/** How many times a removal tries again while an aborted packing still writes. */
const removeMaxRetries = 3

/**
 * Copies a tarball to `target` under a temporary name next to it, then renames it into place, so
 * `target` is never seen half written: not by a reader at the same time, not after a crash. An
 * abort leaves no temporary file behind.
 */
export async function copyTarball(source: string, target: string, abortSignal: AbortSignal): Promise<void> {
	const partial = partialOf(target)
	try {
		await pipeline(createReadStream(source), createWriteStream(partial), { signal: abortSignal })
		await rename(partial, target)
	} catch (error) {
		await rm(partial, { force: true })
		throw error
	}
}

/**
 * Copies a built app's tarball as {@link copyTarball} does, but for what's in `folder`, one of its
 * top-level folders. It unpacks the rest next to `target` and packs that again: `tar` can hang when
 * the entries it reads go straight into a new tarball.
 */
export async function copyTarballWithout(folder: string, source: string, target: string, abortSignal: AbortSignal): Promise<void> {
	const partial = partialOf(target)
	const app = path.join(partial, 'app')
	const packed = path.join(partial, 'app.tgz')
	try {
		await mkdir(app, { recursive: true })
		// Strict, or a file that can't be written is only warned about, and left out.
		const unpacking = tar.x({ strict: true, cwd: app, filter: (entry) => !isInFolder(entry, folder) })
		await pipeline(createReadStream(source), unpacking, { signal: abortSignal })
		await abortable(tar.create({ gzip: true, file: packed, cwd: app, portable: true }, ['.']), abortSignal)
		await rename(packed, target)
	} finally {
		await rm(partial, { recursive: true, force: true, maxRetries: removeMaxRetries })
	}
}

/** A temporary name next to `target`. */
function partialOf(target: string): string {
	return `${target}.${randomBytes(partialNameBytes).toString('hex')}.partial`
}
