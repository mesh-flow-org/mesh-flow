import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises'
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
export interface OciArchiveOptions {
	/** The root filesystem, a folder. */
	readonly rootfs: string
	/** `KEY=value` entries, `PATH` among them. */
	readonly environment: readonly string[]
	/** The folder a process starts in. */
	readonly workingDirectory: string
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
		const layerFile = path.join(layout, 'layer.tar')
		await execFileAsync('tar', ['-cf', layerFile, '--numeric-owner', '-C', options.rootfs, '.'], { signal: abortSignal })
		const layer = await moveIntoBlobs(layerFile, blobs, abortSignal)
		const platform = { architecture: ociArchitecture(), os: ociOs }
		const config = await writeJsonBlob(blobs, {
			...platform,
			config: { Env: options.environment, WorkingDir: options.workingDirectory },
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

/** Moves `file` into the layout's blobs, named by its digest. */
async function moveIntoBlobs(file: string, blobs: string, abortSignal: AbortSignal): Promise<Descriptor> {
	const hash = createHash('sha256')
	await pipeline(createReadStream(file), hash, { signal: abortSignal })
	const hex = hash.digest('hex')
	const { size } = await stat(file)
	await rename(file, path.join(blobs, hex))
	return { digest: `sha256:${hex}`, size }
}

/** Writes `value` as JSON into the layout's blobs, named by its digest. */
async function writeJsonBlob(blobs: string, value: unknown): Promise<Descriptor> {
	const content = Buffer.from(JSON.stringify(value))
	const hex = createHash('sha256').update(content).digest('hex')
	await writeFile(path.join(blobs, hex), content)
	return { digest: `sha256:${hex}`, size: content.length }
}
