import { randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import * as tar from 'tar'
import { isInFolder } from './tarball-entry.mts'

/** Random bytes in a partial file's name, so copies at the same time don't collide. */
const partialNameBytes = 6

/**
 * Copies a tarball to `target` under a temporary name next to it, then renames it into place, so
 * `target` is never seen half written: not by a reader at the same time, not after a crash. An
 * abort leaves no temporary file behind.
 */
export async function copyTarball(source: string, target: string, abortSignal: AbortSignal): Promise<void> {
	await writeWhole(target, (partial) => pipeline(createReadStream(source), createWriteStream(partial), { signal: abortSignal }))
}

/** Copies a tarball as {@link copyTarball} does, but for what's in `folder`, one of its top-level folders. */
export async function copyTarballWithout(folder: string, source: string, target: string, abortSignal: AbortSignal): Promise<void> {
	const pack = new tar.Pack({ gzip: true })
	const parser = new tar.Parser({
		onReadEntry: (entry) => {
			if (isInFolder(entry.path, folder)) entry.resume()
			else pack.add(entry)
		},
	})
	parser.on('end', () => {
		pack.end()
	})
	const failureAbortController = new AbortController()
	const copyAbortSignal = AbortSignal.any([abortSignal, failureAbortController.signal])
	await writeWhole(target, async (partial) => {
		const copying = [
			pipeline(createReadStream(source), parser, { signal: copyAbortSignal }),
			pipeline(pack, createWriteStream(partial), { signal: copyAbortSignal }),
		]
		try {
			await Promise.all(copying)
		} catch (error) {
			// The other half would wait for this one forever.
			failureAbortController.abort(error)
			await Promise.allSettled(copying)
			throw error
		}
	})
}

/** Has `write` write a file next to `target`, and renames it into place once it's whole. */
async function writeWhole(target: string, write: (partial: string) => Promise<void>): Promise<void> {
	const partial = `${target}.${randomBytes(partialNameBytes).toString('hex')}.partial`
	try {
		await write(partial)
		await rename(partial, target)
	} catch (error) {
		await rm(partial, { force: true })
		throw error
	}
}
