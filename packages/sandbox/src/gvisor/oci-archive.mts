import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { z } from 'zod'
import { ociArchitecture } from '../oci-architecture.mts'
import { applyLayer } from './layer.mts'

const execFileAsync = promisify(execFile)

const Descriptor = z.object({
	mediaType: z.string().optional(),
	digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
	platform: z.object({ architecture: z.string(), os: z.string() }).optional(),
})
const Index = z.object({ manifests: z.array(Descriptor).min(1) })
const Manifest = z.object({ config: Descriptor, layers: z.array(Descriptor) })
const ImageConfig = z.object({
	config: z
		.object({
			Env: z.array(z.string()).nullish(),
			// Left out, or `''`, when it's the root.
			WorkingDir: z
				.string()
				.nullish()
				.transform((value) => (value === null || value === undefined || value === '' ? '/' : value)),
		})
		.nullish(),
})

/** What a list of manifests is called, by OCI and by Docker, so an index in an index is followed. */
const indexMediaTypes = new Set(['application/vnd.oci.image.index.v1+json', 'application/vnd.docker.distribution.manifest.list.v2+json'])

/** How deep indexes in indexes go before an archive is taken to loop: `docker save` writes two. */
const maximumIndexDepth = 4

/** What a process in an unpacked image starts with, from its config. */
export interface ImageStart {
	/** `KEY=value` entries, `PATH` among them. */
	readonly environment: readonly string[]
	readonly workingDirectory: string
}

/**
 * Unpacks the image in an OCI archive, a tar of an OCI image layout as `podman save --format
 * oci-archive` or `docker save` (Docker 25 and newer) write it, into the empty folder `rootfs`:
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
		let descriptor = pickManifest(Index.parse(await readJson('index.json', 'index.json')), archive)
		for (let depth = 0; descriptor.mediaType !== undefined && indexMediaTypes.has(descriptor.mediaType); depth++) {
			if (depth === maximumIndexDepth)
				throw new Error(`The image archive ${archive} nests its indexes deeper than ${String(maximumIndexDepth)}.`)
			descriptor = pickManifest(Index.parse(await readJson(blobPath(descriptor.digest), 'image index')), archive)
		}
		const manifest = Manifest.parse(await readJson(blobPath(descriptor.digest), 'manifest'))
		for (const layer of manifest.layers) {
			const file = await regularFile(layout, blobPath(layer.digest))
			await assertDigest(file, layer.digest, abortSignal)
			await applyLayer(file, rootfs, abortSignal)
		}
		const { config } = ImageConfig.parse(await readJson(blobPath(manifest.config.digest), 'image config'))
		return { environment: config?.Env ?? [], workingDirectory: config?.WorkingDir ?? '/' }
	} finally {
		await rm(layout, { recursive: true, force: true })
	}
}

/** The manifest for this machine's architecture, or the only one when the archive names no platform. */
function pickManifest(index: z.infer<typeof Index>, archive: string): z.infer<typeof Descriptor> {
	const architecture = ociArchitecture()
	const withPlatform = index.manifests.filter((manifest) => manifest.platform !== undefined)
	if (withPlatform.length === 0 && index.manifests.length === 1 && index.manifests[0] !== undefined) return index.manifests[0]
	const match = withPlatform.find((manifest) => manifest.platform?.os === 'linux' && manifest.platform.architecture === architecture)
	if (match === undefined) throw new Error(`The image archive ${archive} has no linux/${architecture} image.`)
	return match
}

/** Where a blob is in an image layout, from the layout's root. */
function blobPath(digest: string): string {
	return path.join('blobs', 'sha256', digest.slice('sha256:'.length))
}

/**
 * The file `relative` in the unpacked layout, refused when it is a symbolic link or anything else
 * but a file: a link in an archive could otherwise read any file on the machine.
 */
async function regularFile(layout: string, relative: string): Promise<string> {
	const file = path.join(layout, relative)
	const status = await lstat(file)
	if (!status.isFile()) throw new Error(`${relative} in the image archive isn't a file.`)
	return file
}

/** Checks that `file` has the SHA-256 `digest`, as a layer has to. */
async function assertDigest(file: string, digest: string, abortSignal: AbortSignal): Promise<void> {
	const hash = createHash('sha256')
	await pipeline(createReadStream(file), hash, { signal: abortSignal })
	const actual = `sha256:${hash.digest('hex')}`
	if (actual !== digest) throw new Error(`The image layer ${digest} came in with the digest ${actual}.`)
}
