import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { ociBlobPath, writeOciArchive } from '@mesh-flow/sandbox-image'
import { temporaryDirectory } from '@mesh-flow/test-support'
import { z } from 'zod'

const run = promisify(execFile)

/** What a process starts with in every archive {@link archiveOf} writes. */
export const archiveStart = { environment: ['PATH=/usr/bin', 'TOOL=installed'], workingDirectory: '/workspace' }

/** An OCI archive of a root filesystem with `files` in it, as a backend's build writes one. */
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

/**
 * Unpacks the tar `archive` into the folder `target`. The archive is named from its own folder: GNU
 * tar, which Git brings on Windows, takes the `C:` of a full path for a host.
 */
export async function unpackArchive(archive: string, target: string, abortSignal: AbortSignal): Promise<void> {
	await run('tar', ['-xf', path.basename(archive), '-C', target], { cwd: path.dirname(archive), signal: abortSignal })
}

/** `archive` unpacked, changed by `edit` in its layout folder, and packed again. */
export async function repackedArchive(archive: string, edit: (layout: string) => Promise<void>, abortSignal: AbortSignal): Promise<string> {
	const directory = await temporaryDirectory()
	const layout = path.join(directory, 'layout')
	await mkdir(layout)
	await unpackArchive(archive, layout, abortSignal)
	await edit(layout)
	const repacked = path.join(directory, 'repacked.tar')
	await run('tar', ['-cf', path.basename(repacked), '-C', layout, '.'], { cwd: directory, signal: abortSignal })
	return repacked
}

/** Where the blob `digest` is in the layout folder `layout`. */
export function blobFile(layout: string, digest: string): string {
	return path.join(layout, ociBlobPath(digest))
}

const Descriptor = z.looseObject({ digest: z.string() })
/** An OCI layout's `index.json`, as far as a test reads it, with the rest kept as it is. */
export const Index = z.looseObject({ manifests: z.tuple([Descriptor], Descriptor) })
/** An image manifest, as far as a test reads it, with the rest kept as it is. */
const Manifest = z.looseObject({ config: Descriptor, layers: z.tuple([Descriptor], Descriptor) })

/** A JSON file of an unpacked layout, read with `schema`. */
export async function readLayoutJson<Value>(schema: z.ZodType<Value>, file: string): Promise<Value> {
	return schema.parse(JSON.parse(await readFile(file, 'utf8')))
}

/** The manifest of the first image in the layout folder `layout`. */
export async function firstManifest(layout: string): Promise<z.infer<typeof Manifest>> {
	const index = await readLayoutJson(Index, path.join(layout, 'index.json'))
	return await readLayoutJson(Manifest, blobFile(layout, index.manifests[0].digest))
}

/** The image config in an OCI archive: its one manifest's config blob. */
export async function configOf(archive: string, abortSignal: AbortSignal): Promise<unknown> {
	const layout = await temporaryDirectory()
	await unpackArchive(archive, layout, abortSignal)
	const manifest = await firstManifest(layout)
	return await readLayoutJson(z.unknown(), blobFile(layout, manifest.config.digest))
}
