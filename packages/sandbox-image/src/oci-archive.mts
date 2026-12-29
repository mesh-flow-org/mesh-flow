import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { hasErrorCode } from './has-error-code.mts'
import type { ImageStart } from './image-start.mts'
import { ociBlobPath } from './oci-blob.mts'
import { countedBytes, followFileGrowth, noProgress, type ProgressListener } from './progress.mts'
import { digestPrefix, ociArchitecture, ociMediaTypes, ociOperatingSystem } from './oci.mts'

const execFileAsync = promisify(execFile)

/** The version of the OCI image spec's manifests and index this writes. */
const ociSchemaVersion = 2

/** The version of the OCI image layout this writes, in its `oci-layout` file. */
const ociLayoutVersion = '1.0.0'

/** The layer's file in the layout before it is moved into the blobs under its digest. */
const layerFileName = 'layer.tar'

/** The packed layout's file, in the layout folder until it is moved to where it belongs. */
const archiveFileName = 'archive.tar'

/** How many times removing the layout folder is tried again: Windows keeps it while an aborted `tar` still ends in it. */
const removeMaxRetries = 3

/** How a layer is opened: never through a link, and without waiting on a pipe's writer. */
const layerOpenFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

/** What {@link writeOciArchive} packs: a root filesystem and what a process in it starts with. */
export type OciArchiveOptions = ImageStart & {
	/** The archive to write: a tar of an OCI image layout. */
	readonly archive: string
	/** Hears how far each task of the packing has come, a file's worth of bytes at a time. Default: nothing hears it. */
	readonly progress?: ProgressListener
	/** Stops the packing; nothing is left of the archive or its layout. */
	readonly abortSignal: AbortSignal
} & (
		| {
				/** The root filesystem, a folder. */
				readonly rootfs: string
		  }
		| {
				/**
				 * The root filesystem packed already, as a tar with the paths from `.`, which becomes the
				 * layer as it is. It has to be a file itself, not a link or a pipe: a build step may have
				 * put one there, leading to a file of this machine or never ending.
				 */
				readonly layer: string
		  }
	)

/**
 * Packs a root filesystem as an OCI image with one layer, into a tar of an OCI image layout, what
 * the gVisor and microsandbox backends import. Needs GNU tar, which keeps owners, modes and special files as they are.
 */
export async function writeOciArchive(options: OciArchiveOptions): Promise<void> {
	const { abortSignal } = options
	const progress = options.progress ?? noProgress
	const layout = await mkdtemp(`${options.archive}.layout-`)
	// In the layout folder, so two packings of one archive never write the same file.
	const partial = path.join(layout, archiveFileName)
	try {
		const blobs = path.join(layout, 'blobs', 'sha256')
		await mkdir(blobs, { recursive: true })
		const layer =
			'layer' in options
				? await copyIntoBlobs(options.layer, layout, progress, abortSignal)
				: await moveIntoBlobs(await packLayer(options.rootfs, layout, progress, abortSignal), layout, progress, abortSignal)
		const platform = { architecture: ociArchitecture(), os: ociOperatingSystem }
		const config = await writeJsonBlob(
			layout,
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
			layout,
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
		// The archive is named from the layout folder: GNU tar, which Git brings on Windows, takes the `C:` of a full path for a host.
		await followFileGrowth({
			file: partial,
			task: 'Writing the image archive',
			totalBytes: layer.size,
			work: execFileAsync('tar', ['-cf', archiveFileName, 'oci-layout', 'index.json', 'blobs'], { cwd: layout, signal: abortSignal }),
			progress,
			abortSignal,
		})
		await rename(partial, options.archive)
	} finally {
		await rm(layout, { recursive: true, force: true, maxRetries: removeMaxRetries })
	}
}

/** A blob's digest and size, as a descriptor in the OCI spec names them. */
interface Descriptor {
	readonly digest: string
	readonly size: number
}

/** Packs the folder `rootfs` as a layer in the layout, keeping owners, modes and special files. */
async function packLayer(rootfs: string, layout: string, progress: ProgressListener, abortSignal: AbortSignal): Promise<string> {
	const layer = path.join(layout, layerFileName)
	await followFileGrowth({
		file: layer,
		task: 'Packing the root filesystem',
		// Run in the layout folder, as GNU tar takes the `C:` of a full path to the archive for a host. So `rootfs` has to be a full path.
		work: execFileAsync('tar', ['-cf', layerFileName, '--numeric-owner', '-C', path.resolve(rootfs), '.'], {
			cwd: layout,
			signal: abortSignal,
		}),
		progress,
		abortSignal,
	})
	return layer
}

/** Moves `file` into the layout's blobs, named by its digest. */
async function moveIntoBlobs(file: string, layout: string, progress: ProgressListener, abortSignal: AbortSignal): Promise<Descriptor> {
	const descriptor = await describeBlob(file, progress, abortSignal)
	await rename(file, path.join(layout, ociBlobPath(descriptor.digest)))
	return descriptor
}

/**
 * Copies `file` into the layout's blobs, named by its digest: it's someone else's to keep. Read
 * once, from what was opened, and only when that is the file looked at first, so it can't be
 * swapped for a link between the check and the copy. Windows opens through a link whatever the
 * flags, which the first look catches.
 */
async function copyIntoBlobs(file: string, layout: string, progress: ProgressListener, abortSignal: AbortSignal): Promise<Descriptor> {
	const linkRefused = `The image's layer ${file} is a link, which isn't taken.`
	const seen = await lstat(file)
	if (seen.isSymbolicLink()) throw new Error(linkRefused)
	if (!seen.isFile()) throw new Error(`The image's layer ${file} isn't a file.`)
	const handle = await open(file, layerOpenFlags).catch((error: unknown) => {
		throw new Error(hasErrorCode(error, 'ELOOP') ? linkRefused : `The image's layer ${file} couldn't be opened.`, { cause: error })
	})
	try {
		const status = await handle.stat()
		if (!status.isFile() || status.ino !== seen.ino || status.dev !== seen.dev) {
			throw new Error(`The image's layer ${file} was replaced while it was read.`)
		}
		const copy = path.join(layout, layerFileName)
		await pipeline(
			handle.createReadStream({ autoClose: false }),
			countedBytes({ task: 'Copying the layer', totalBytes: status.size, progress }),
			createWriteStream(copy),
			{ signal: abortSignal },
		)
		return await moveIntoBlobs(copy, layout, progress, abortSignal)
	} finally {
		await handle.close()
	}
}

/** The digest and size of `file`. */
async function describeBlob(file: string, progress: ProgressListener, abortSignal: AbortSignal): Promise<Descriptor> {
	const { size } = await stat(file)
	const hash = createHash('sha256')
	await pipeline(createReadStream(file), countedBytes({ task: 'Hashing the layer', totalBytes: size, progress }), hash, {
		signal: abortSignal,
	})
	return { digest: `${digestPrefix}${hash.digest('hex')}`, size }
}

/** Writes `value` as JSON into the layout's blobs, named by its digest. */
async function writeJsonBlob(layout: string, value: unknown, abortSignal: AbortSignal): Promise<Descriptor> {
	const content = Buffer.from(JSON.stringify(value))
	const digest = `${digestPrefix}${createHash('sha256').update(content).digest('hex')}`
	await writeFile(path.join(layout, ociBlobPath(digest)), content, { signal: abortSignal })
	return { digest, size: content.length }
}
