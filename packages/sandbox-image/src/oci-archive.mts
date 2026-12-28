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
	readonly workingDirectory: string
	/** Who a process in it runs as, as `USER` names it. Default: root. */
	readonly user?: string
	/** The archive to write: a tar of an OCI image layout. */
	readonly out: string
	readonly abortSignal: AbortSignal
}

/**
 * Packs a root filesystem as an OCI image with one layer, into a tar of an OCI image layout: what
 * `podman save --format oci-archive` writes, and what every sandbox backend imports. Needs GNU tar,
 * which keeps owners, modes and special files as they are.
 */
export async function writeOciArchive(options: OciArchiveOptions): Promise<void> {
	const { abortSignal } = options
	const layout = await mkdtemp(`${options.out}.layout-`)
	try {
		const blobs = path.join(layout, 'blobs', 'sha256')
		await mkdir(blobs, { recursive: true })
		const layerFile = 'layer' in options ? options.layer : path.join(layout, 'layer.tar')
		if ('rootfs' in options) {
			await execFileAsync('tar', ['-cf', layerFile, '--numeric-owner', '-C', options.rootfs, '.'], { signal: abortSignal })
		}
		const layer = await blobOf(layerFile, blobs, abortSignal, { copy: 'layer' in options })
		const architecture = process.arch === 'arm64' ? 'arm64' : 'amd64'
		const config = await jsonBlob(blobs, {
			architecture,
			os: 'linux',
			config: {
				Env: options.environment,
				WorkingDir: options.workingDirectory,
				...(options.user === undefined ? {} : { User: options.user }),
			},
			rootfs: { type: 'layers', diff_ids: [layer.digest] },
		})
		const manifest = await jsonBlob(blobs, {
			schemaVersion: 2,
			mediaType: ociMediaTypes.manifest,
			config: { mediaType: ociMediaTypes.config, ...config },
			layers: [{ mediaType: ociMediaTypes.layer, ...layer }],
		})
		await writeFile(path.join(layout, 'oci-layout'), JSON.stringify({ imageLayoutVersion: '1.0.0' }))
		const platform = { architecture, os: 'linux' }
		await writeFile(
			path.join(layout, 'index.json'),
			JSON.stringify({
				schemaVersion: 2,
				mediaType: ociMediaTypes.index,
				manifests: [{ mediaType: ociMediaTypes.manifest, ...manifest, platform }],
			}),
		)
		const partial = `${options.out}.partial`
		await execFileAsync('tar', ['-cf', partial, '-C', layout, 'oci-layout', 'index.json', 'blobs'], { signal: abortSignal })
		await rename(partial, options.out)
	} finally {
		await rm(layout, { recursive: true, force: true })
	}
}

/** A blob's digest and size, as a descriptor in the OCI spec names them. */
interface Descriptor {
	readonly digest: string
	readonly size: number
}

/** Moves `file` into the layout's blobs, named by its digest, or copies it there when it's someone else's to keep. */
async function blobOf(file: string, blobs: string, abortSignal: AbortSignal, { copy = false } = {}): Promise<Descriptor> {
	const hash = createHash('sha256')
	await pipeline(createReadStream(file), hash, { signal: abortSignal })
	const hex = hash.digest('hex')
	const { size } = await stat(file)
	await (copy ? copyFile(file, path.join(blobs, hex)) : rename(file, path.join(blobs, hex)))
	return { digest: `sha256:${hex}`, size }
}

async function jsonBlob(blobs: string, value: unknown): Promise<Descriptor> {
	const content = Buffer.from(JSON.stringify(value))
	const hex = createHash('sha256').update(content).digest('hex')
	await writeFile(path.join(blobs, hex), content)
	return { digest: `sha256:${hex}`, size: content.length }
}
