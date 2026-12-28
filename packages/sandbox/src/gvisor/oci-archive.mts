import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { z } from 'zod'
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
	config: z.object({ Env: z.array(z.string()).nullish(), WorkingDir: z.string().nullish() }).nullish(),
})

const indexMediaTypes = new Set(['application/vnd.oci.image.index.v1+json', 'application/vnd.docker.distribution.manifest.list.v2+json'])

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
		const blob = (digest: string) => path.join(layout, 'blobs', 'sha256', digest.slice('sha256:'.length))
		const readJson = async (file: string, what: string): Promise<unknown> => {
			try {
				return JSON.parse(await readFile(file, { encoding: 'utf8', signal: abortSignal }))
			} catch (error) {
				throw new Error(`The image archive ${archive} has no readable ${what}.`, { cause: error })
			}
		}
		let descriptor = pickManifest(Index.parse(await readJson(path.join(layout, 'index.json'), 'index.json')), archive)
		while (descriptor.mediaType !== undefined && indexMediaTypes.has(descriptor.mediaType)) {
			descriptor = pickManifest(Index.parse(await readJson(blob(descriptor.digest), 'image index')), archive)
		}
		const manifest = Manifest.parse(await readJson(blob(descriptor.digest), 'manifest'))
		for (const layer of manifest.layers) {
			await assertDigest(blob(layer.digest), layer.digest, abortSignal)
			await applyLayer(blob(layer.digest), rootfs, abortSignal)
		}
		const { config } = ImageConfig.parse(await readJson(blob(manifest.config.digest), 'image config'))
		const workingDirectory = config?.WorkingDir
		return {
			environment: config?.Env ?? [],
			workingDirectory: workingDirectory === undefined || workingDirectory === null || workingDirectory === '' ? '/' : workingDirectory,
		}
	} finally {
		await rm(layout, { recursive: true, force: true })
	}
}

/** The manifest for this machine's architecture, or the only one when the archive names no platform. */
function pickManifest(index: z.infer<typeof Index>, archive: string): z.infer<typeof Descriptor> {
	const architecture = process.arch === 'arm64' ? 'arm64' : 'amd64'
	const platformed = index.manifests.filter((manifest) => manifest.platform !== undefined)
	if (platformed.length === 0 && index.manifests.length === 1 && index.manifests[0] !== undefined) return index.manifests[0]
	const match = platformed.find((manifest) => manifest.platform?.os === 'linux' && manifest.platform.architecture === architecture)
	if (match === undefined) throw new Error(`The image archive ${archive} has no linux/${architecture} image.`)
	return match
}

async function assertDigest(file: string, digest: string, abortSignal: AbortSignal): Promise<void> {
	const hash = createHash('sha256')
	await pipeline(createReadStream(file), hash, { signal: abortSignal })
	const actual = `sha256:${hash.digest('hex')}`
	if (actual !== digest) throw new Error(`The image layer ${digest} came in with the digest ${actual}.`)
}
