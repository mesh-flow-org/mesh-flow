import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Media types of the OCI image spec, as an archive from `docker save` or `podman save` uses them. */
export const ociMediaTypes = {
	index: 'application/vnd.oci.image.index.v1+json',
	manifest: 'application/vnd.oci.image.manifest.v1+json',
	config: 'application/vnd.oci.image.config.v1+json',
	layer: 'application/vnd.oci.image.layer.v1.tar',
} as const

/** The only operating system a sandbox image is for. */
const ociOs = 'linux'

/** This machine's architecture as the OCI image spec names it: `arm64` on ARM, else `amd64`. */
function ociArchitecture(): 'arm64' | 'amd64' {
	return process.arch === 'arm64' ? 'arm64' : 'amd64'
}

/** What {@link writeOciArchive} packs: a root filesystem and what a process in it starts with. */
export type OciArchiveOptions = OciImageSettings &
	(
		| {
				/** The root filesystem, a folder. */
				readonly rootfs: string
		  }
		| {
				/** The root filesystem packed already, as a tar with the paths from `.`, which becomes the layer as it is. */
				readonly layer: string
		  }
	)

/** What {@link OciArchiveOptions} says besides the root filesystem. */
export interface OciImageSettings {
	/** `KEY=value` entries, `PATH` among them. */
	readonly environment: readonly string[]
	/** The folder a process starts in. */
	readonly workingDirectory: string
	/** Who a process in it runs as, as `USER` names it. Default: root. */
	readonly user?: string
	/** The archive to write: a tar of an OCI image layout. */
	readonly archive: string
	readonly abortSignal: AbortSignal
}

/**
 * Packs a root filesystem as an OCI image with one layer, into a tar of an OCI image layout: what
 * `podman save --format oci-archive` writes, and what every sandbox backend imports. Needs GNU tar,
 * which keeps owners, modes and special files as they are.
 */
export async function writeOciArchive(options: OciArchiveOptions): Promise<void> {
	const { abortSignal } = options
	const layout = await mkdtemp(`${options.archive}.layout-`)
	const partial = `${options.archive}.partial`
	try {
		const blobs = path.join(layout, 'blobs', 'sha256')
		await mkdir(blobs, { recursive: true })
		const layer =
			'layer' in options
				? await copyIntoBlobs(options.layer, blobs, abortSignal)
				: await moveIntoBlobs(await packLayer(options.rootfs, layout, abortSignal), blobs, abortSignal)
		const platform = { architecture: ociArchitecture(), os: ociOs }
		const config = await writeJsonBlob(blobs, {
			...platform,
			config: {
				Env: options.environment,
				WorkingDir: options.workingDirectory,
				...(options.user === undefined ? {} : { User: options.user }),
			},
			rootfs: { type: 'layers', diff_ids: [layer.digest] },
		})
		const manifest = await writeJsonBlob(blobs, {
			schemaVersion: 2,
			mediaType: ociMediaTypes.manifest,
			config: { mediaType: ociMediaTypes.config, ...config },
			layers: [{ mediaType: ociMediaTypes.layer, ...layer }],
		})
		await writeFile(path.join(layout, 'oci-layout'), JSON.stringify({ imageLayoutVersion: '1.0.0' }))
		await writeFile(
			path.join(layout, 'index.json'),
			JSON.stringify({
				schemaVersion: 2,
				mediaType: ociMediaTypes.index,
				manifests: [{ mediaType: ociMediaTypes.manifest, ...manifest, platform }],
			}),
		)
		await execFileAsync('tar', ['-cf', partial, '-C', layout, 'oci-layout', 'index.json', 'blobs'], { signal: abortSignal })
		await rename(partial, options.archive)
	} finally {
		await rm(layout, { recursive: true, force: true })
		await rm(partial, { force: true })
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

/** What an OCI digest starts with, before its hex: the layout's blobs are SHA-256 ones. */
const digestPrefix = 'sha256:'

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
async function writeJsonBlob(blobs: string, value: unknown): Promise<Descriptor> {
	const content = Buffer.from(JSON.stringify(value))
	const hex = createHash('sha256').update(content).digest('hex')
	await writeFile(path.join(blobs, hex), content)
	return { digest: `${digestPrefix}${hex}`, size: content.length }
}
