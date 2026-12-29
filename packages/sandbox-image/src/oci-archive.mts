import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'

import type { ImageStart } from './image-start.mts'
import { digestPrefix, ociArchitecture, ociMediaTypes, ociOperatingSystem } from './oci.mts'

const execFileAsync = promisify(execFile)

/** The version of the OCI image spec's manifests and index this writes. */
const ociSchemaVersion = 2

/** The version of the OCI image layout this writes, in its `oci-layout` file. */
const ociLayoutVersion = '1.0.0'

/** What {@link writeOciArchive} packs: a root filesystem and what a process in it starts with. */
export type OciArchiveOptions = ImageStart & {
	/** The archive to write: a tar of an OCI image layout. */
	readonly archive: string
	/** Stops the packing; nothing is left of the archive or its layout. */
	readonly abortSignal: AbortSignal
} & (
		| {
				/** The root filesystem, a folder. */
				readonly rootfs: string
		  }
		| {
				/** The root filesystem packed already, as a tar with the paths from `.`, which becomes the layer as it is. */
				readonly layer: string
		  }
	)

/**
 * Packs a root filesystem as an OCI image with one layer, into a tar of an OCI image layout: what
 * `podman save --format oci-archive` writes, and what every sandbox backend imports. Needs GNU tar,
 * which keeps owners, modes and special files as they are.
 */
export async function writeOciArchive(options: OciArchiveOptions): Promise<void> {
	const { abortSignal } = options
	const layout = await mkdtemp(`${options.archive}.layout-`)
	// In the layout folder, so two packings of one archive never write the same file.
	const partial = path.join(layout, 'archive.tar')
	try {
		const blobs = path.join(layout, 'blobs', 'sha256')
		await mkdir(blobs, { recursive: true })
		const layer =
			'layer' in options
				? await copyIntoBlobs(options.layer, blobs, abortSignal)
				: await moveIntoBlobs(await packLayer(options.rootfs, layout, abortSignal), blobs, abortSignal)
		const platform = { architecture: ociArchitecture(), os: ociOperatingSystem }
		const config = await writeJsonBlob(
			blobs,
			{
				...platform,
				config: {
					Env: options.environment,
					WorkingDir: options.workingDirectory,
					...(options.user === undefined ? {} : { User: options.user }),
				},
				rootfs: { type: 'layers', diff_ids: [layer.digest] },
			},
			abortSignal,
		)
		const manifest = await writeJsonBlob(
			blobs,
			{
				schemaVersion: ociSchemaVersion,
				mediaType: ociMediaTypes.manifest,
				config: { mediaType: ociMediaTypes.config, ...config },
				layers: [{ mediaType: ociMediaTypes.layer, ...layer }],
			},
			abortSignal,
		)
		await writeFile(path.join(layout, 'oci-layout'), JSON.stringify({ imageLayoutVersion: ociLayoutVersion }), { signal: abortSignal })
		await writeFile(
			path.join(layout, 'index.json'),
			JSON.stringify({
				schemaVersion: ociSchemaVersion,
				mediaType: ociMediaTypes.index,
				manifests: [{ mediaType: ociMediaTypes.manifest, ...manifest, platform }],
			}),
			{ signal: abortSignal },
		)
		await execFileAsync('tar', ['-cf', partial, '-C', layout, 'oci-layout', 'index.json', 'blobs'], { signal: abortSignal })
		await rename(partial, options.archive)
	} finally {
		await rm(layout, { recursive: true, force: true })
	}
}

/** A blob's digest and size, as a descriptor in the OCI spec names them. */
interface Descriptor {
	readonly digest: string
	readonly size: number
}

/** Packs the folder `rootfs` as a layer in the layout, keeping owners, modes and special files. */
async function packLayer(rootfs: string, layout: string, abortSignal: AbortSignal): Promise<string> {
	const layerFile = path.join(layout, 'layer.tar')
	await execFileAsync('tar', ['-cf', layerFile, '--numeric-owner', '-C', rootfs, '.'], { signal: abortSignal })
	return layerFile
}

/** Moves `file` into the layout's blobs, named by its digest. */
async function moveIntoBlobs(file: string, blobs: string, abortSignal: AbortSignal): Promise<Descriptor> {
	const descriptor = await describeBlob(file, abortSignal)
	await rename(file, blobPath(blobs, descriptor))
	return descriptor
}

/** Copies `file` into the layout's blobs, named by its digest: it's someone else's to keep. */
async function copyIntoBlobs(file: string, blobs: string, abortSignal: AbortSignal): Promise<Descriptor> {
	const descriptor = await describeBlob(file, abortSignal)
	await copyFile(file, blobPath(blobs, descriptor))
	return descriptor
}

/** The digest and size of `file`. */
async function describeBlob(file: string, abortSignal: AbortSignal): Promise<Descriptor> {
	const hash = createHash('sha256')
	await pipeline(createReadStream(file), hash, { signal: abortSignal })
	const { size } = await stat(file)
	return { digest: `${digestPrefix}${hash.digest('hex')}`, size }
}

/** Where a blob goes in the layout's blobs. */
function blobPath(blobs: string, descriptor: Descriptor): string {
	return path.join(blobs, descriptor.digest.slice(digestPrefix.length))
}

/** Writes `value` as JSON into the layout's blobs, named by its digest. */
async function writeJsonBlob(blobs: string, value: unknown, abortSignal: AbortSignal): Promise<Descriptor> {
	const content = Buffer.from(JSON.stringify(value))
	const hex = createHash('sha256').update(content).digest('hex')
	await writeFile(path.join(blobs, hex), content, { signal: abortSignal })
	return { digest: `${digestPrefix}${hex}`, size: content.length }
}
