import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readFile, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import {
	digestPattern,
	digestPrefix,
	indexMediaTypes,
	ociArchitecture,
	ociOperatingSystem,
	type ImageStart,
} from '@mesh-flow/sandbox-image'
import { z } from 'zod'
import { ImageConfig } from './image-config.mts'
import { applyLayer } from './layer.mts'

const execFileAsync = promisify(execFile)

/** What an index or manifest says of a blob: its digest, and for an image the platform it's for. */
const Descriptor = z.object({
	mediaType: z.string().optional(),
	digest: z.string().regex(digestPattern),
	platform: z.object({ architecture: z.string(), os: z.string() }).optional(),
})
/** An OCI layout's `index.json`, or an image index in it: the manifests it lists. */
const Index = z.object({ manifests: z.array(Descriptor).min(1) })
/** An image manifest: its config and its layers, bottom first. */
const Manifest = z.object({ config: Descriptor, layers: z.array(Descriptor) })

/** How deep indexes in indexes go before an archive is taken to loop: an engine's archive has one. */
const maximumIndexDepth = 4

/**
 * Unpacks the image in an OCI archive, a tar of an OCI image layout as the engine's builds write it
 * with `writeOciArchive` (`@mesh-flow/sandbox-image`), into the empty folder `rootfs`:
 * the manifest for this machine's architecture, each layer in order, checked against its digest.
 * Needs GNU tar.
 */
export async function unpackOciArchive(archive: string, rootfs: string, abortSignal: AbortSignal): Promise<ImageStart> {
	const layout = `${rootfs}.archive`
	await rm(layout, { recursive: true, force: true })
	await mkdir(layout, { recursive: true })
	try {
		await execFileAsync('tar', ['-xf', archive, '-C', layout], { signal: abortSignal })
		const readJson = async (file: string, description: string): Promise<unknown> => {
			try {
				return JSON.parse(await readFile(await regularFile(layout, file), { encoding: 'utf8', signal: abortSignal }))
			} catch (error) {
				throw new Error(`The image archive ${archive} has no readable ${description}.`, { cause: error })
			}
		}
		const readBlobJson = async (digest: string, description: string): Promise<unknown> => {
			try {
				await assertDigest(await regularFile(layout, blobPath(digest)), digest, abortSignal)
			} catch (error) {
				throw new Error(`The image archive ${archive} has no readable ${description}.`, { cause: error })
			}
			return readJson(blobPath(digest), description)
		}
		let descriptor = pickManifest(Index.parse(await readJson('index.json', 'index.json')), archive)
		for (let depth = 0; descriptor.mediaType !== undefined && indexMediaTypes.includes(descriptor.mediaType); depth++) {
			if (depth === maximumIndexDepth)
				throw new Error(`The image archive ${archive} nests its indexes deeper than ${String(maximumIndexDepth)}.`)
			descriptor = pickManifest(Index.parse(await readBlobJson(descriptor.digest, 'image index')), archive)
		}
		const manifest = Manifest.parse(await readBlobJson(descriptor.digest, 'manifest'))
		for (const layer of manifest.layers) {
			const file = await regularFile(layout, blobPath(layer.digest))
			await assertDigest(file, layer.digest, abortSignal)
			await applyLayer(file, rootfs, abortSignal)
		}
		return ImageConfig.parse(await readBlobJson(manifest.config.digest, 'image config'))
	} finally {
		await rm(layout, { recursive: true, force: true })
	}
}

/** The manifest for this machine's architecture, or the only one when the archive names no platform. */
function pickManifest(index: z.infer<typeof Index>, archive: string): z.infer<typeof Descriptor> {
	const architecture = ociArchitecture()
	const withPlatform = index.manifests.filter((manifest) => manifest.platform !== undefined)
	if (withPlatform.length === 0 && index.manifests.length === 1 && index.manifests[0] !== undefined) return index.manifests[0]
	const match = withPlatform.find(
		(manifest) => manifest.platform?.os === ociOperatingSystem && manifest.platform.architecture === architecture,
	)
	if (match === undefined) throw new Error(`The image archive ${archive} has no ${ociOperatingSystem}/${architecture} image.`)
	return match
}

/** Where a blob is in an image layout, from the layout's root. */
function blobPath(digest: string): string {
	return path.join('blobs', 'sha256', digest.slice(digestPrefix.length))
}

/**
 * The file `relative` in the unpacked layout, refused when it is a symbolic link or anything else
 * but a file, or a link on its way leads out of the layout: a link in an archive could otherwise
 * read any file on the machine.
 */
async function regularFile(layout: string, relative: string): Promise<string> {
	const file = path.join(layout, relative)
	const [status, real, realLayout] = await Promise.all([lstat(file), realpath(file), realpath(layout)])
	const fromLayout = path.relative(realLayout, real)
	const inLayout = fromLayout !== '..' && !fromLayout.startsWith(`..${path.sep}`) && !path.isAbsolute(fromLayout)
	if (!inLayout) throw new Error(`${relative} in the image archive leads out of it.`)
	if (!status.isFile()) throw new Error(`${relative} in the image archive isn't a file.`)
	return file
}

/** Checks that `file` has the SHA-256 `digest`, as every blob in a layout has to. */
async function assertDigest(file: string, digest: string, abortSignal: AbortSignal): Promise<void> {
	const hash = createHash('sha256')
	await pipeline(createReadStream(file), hash, { signal: abortSignal })
	const actual = `${digestPrefix}${hash.digest('hex')}`
	if (actual !== digest) throw new Error(`The image blob ${digest} came in with the digest ${actual}.`)
}
