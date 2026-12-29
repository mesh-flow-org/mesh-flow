import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { digestPrefix, writeOciArchive } from '@mesh-flow/sandbox-image'
import { temporaryDirectory } from '@mesh-flow/test-support'
import { z } from 'zod'

const run = promisify(execFile)

/** What a process starts with in every archive {@link archiveOf} writes. */
export const archiveStart = { environment: ['PATH=/usr/bin', 'TOOL=installed'], workingDirectory: '/workspace' }

/** An OCI archive of a root filesystem with `files` in it, as the engine's builders write one. */
export async function archiveOf(files: Readonly<Record<string, string>>, abortSignal: AbortSignal): Promise<string> {
	const directory = await temporaryDirectory()
	const rootfs = path.join(directory, 'rootfs')
	for (const [relative, content] of Object.entries(files)) {
		await mkdir(path.dirname(path.join(rootfs, relative)), { recursive: true })
		await writeFile(path.join(rootfs, relative), content)
	}
	const archive = path.join(directory, 'image.tar')
	await writeOciArchive({ rootfs, ...archiveStart, archive, abortSignal })
	return archive
}

/** `archive` unpacked, changed by `edit` in its layout folder, and packed again. */
export async function repackedArchive(archive: string, edit: (layout: string) => Promise<void>, abortSignal: AbortSignal): Promise<string> {
	const directory = await temporaryDirectory()
	const layout = path.join(directory, 'layout')
	await mkdir(layout)
	await run('tar', ['-xf', archive, '-C', layout], { signal: abortSignal })
	await edit(layout)
	const repacked = path.join(directory, 'repacked.tar')
	await run('tar', ['-cf', repacked, '-C', layout, '.'], { signal: abortSignal })
	return repacked
}

/** Where the blob `digest` is in the layout folder `layout`. */
export function blobFile(layout: string, digest: string): string {
	return path.join(layout, 'blobs', 'sha256', digest.slice(digestPrefix.length))
}

/** An OCI layout's index, with the one manifest a test archive has. */
const Index = z.object({ manifests: z.tuple([z.object({ digest: z.string() })]) })
/** An image manifest, as far as a test reads it: its config. */
const Manifest = z.object({ config: z.object({ digest: z.string() }) })

/** The image config in an OCI archive: its one manifest's config blob. */
export async function configOf(archive: string, abortSignal: AbortSignal): Promise<unknown> {
	const folder = await temporaryDirectory()
	await run('tar', ['-xf', archive, '-C', folder], { signal: abortSignal })
	const read = (file: string) => readFile(file, { encoding: 'utf8', signal: abortSignal })
	const index = Index.parse(JSON.parse(await read(path.join(folder, 'index.json'))))
	const manifest = Manifest.parse(JSON.parse(await read(blobFile(folder, index.manifests[0].digest))))
	return JSON.parse(await read(blobFile(folder, manifest.config.digest)))
}
