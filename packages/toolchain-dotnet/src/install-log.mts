import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

/**
 * Where a failed install's output goes, one file per checkout. The result names the file rather
 * than holding the output, which has timestamps in it: a prompt with the result in it stays the
 * same on a rerun, so the loop it starts resumes.
 */
const installLogDirectory = path.join(tmpdir(), 'mesh-flow', 'install-dependencies')

/** How much of the checkout's path the log's name keeps, as a hash, so two checkouts of the same name don't share a log. */
const hashLength = 12

/** Writes a failed install's output, and resolves to the file it's in: the same file for the same checkout every time. */
export async function writeInstallLog(directory: string, output: string): Promise<string> {
	const hash = createHash('sha256').update(directory).digest('hex').slice(0, hashLength)
	const log = path.join(installLogDirectory, `${path.basename(directory)}-${hash}-dotnet.log`)
	await mkdir(installLogDirectory, { recursive: true })
	await writeFile(log, output)
	return log
}
