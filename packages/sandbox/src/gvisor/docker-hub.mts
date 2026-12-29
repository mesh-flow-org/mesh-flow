import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { digestPrefix, dockerHub, manifestAccept, ociArchitecture, ociOperatingSystem, parseImageName } from '@mesh-flow/sandbox-image'
import { z } from 'zod'

/** Where Docker Hub serves images, as a URL. */
const dockerHubUrl = `https://${dockerHub}`

const Token = z.object({ token: z.string() })
const Index = z.object({
	manifests: z.array(
		z.object({
			digest: z.string(),
			platform: z.object({ architecture: z.string(), os: z.string() }).optional(),
		}),
	),
})
const Manifest = z.object({ config: z.object({ digest: z.string() }), layers: z.array(z.object({ digest: z.string() })) })
export type Manifest = z.infer<typeof Manifest>

/** One image on Docker Hub, with the pull token every request needs. */
export interface Repository {
	readonly name: string
	readonly token: string
}

/**
 * `node:26-slim` → `library/node` and `26-slim`; `node@sha256:…` → `library/node` and the digest.
 * Docker Hub only: a reference that names another registry is refused.
 */
export function parseImage(image: string): { name: string; reference: string } {
	const { registry, repository, reference } = parseImageName(image)
	if (registry !== dockerHub)
		throw new Error(
			`Only Docker Hub images are supported on gVisor, not ${image}: use one from Docker Hub, or deploy where microsandbox runs.`,
		)
	return { name: repository, reference }
}

/** An anonymous pull token for one repository. */
export async function openRepository(name: string, abortSignal: AbortSignal): Promise<Repository> {
	const url = `https://auth.docker.io/token?service=registry.docker.io&scope=repository:${name}:pull`
	const response = await fetch(url, { signal: abortSignal })
	if (!response.ok) throw new Error(`Docker Hub refused a pull token for ${name}: ${String(response.status)}`)
	return { name, token: Token.parse(await response.json()).token }
}

/** The manifest for this machine's architecture, also when the reference names an index. */
export async function platformManifest(repository: Repository, reference: string, abortSignal: AbortSignal): Promise<Manifest> {
	const architecture = ociArchitecture()
	const manifestUrl = (manifestReference: string) => `${dockerHubUrl}/v2/${repository.name}/manifests/${manifestReference}`
	let body: unknown = await (await get(repository, manifestUrl(reference), abortSignal, manifestAccept)).json()
	const index = Index.safeParse(body)
	if (index.success) {
		const match = index.data.manifests.find(
			(entry) => entry.platform?.os === ociOperatingSystem && entry.platform.architecture === architecture,
		)
		if (!match) throw new Error(`${repository.name}:${reference} has no ${ociOperatingSystem}/${architecture} image.`)
		body = await (await get(repository, manifestUrl(match.digest), abortSignal, manifestAccept)).json()
	}
	return Manifest.parse(body)
}

/** A small blob, such as the image config, checked against its digest. */
export async function blob(repository: Repository, digest: string, abortSignal: AbortSignal): Promise<Buffer> {
	const content = Buffer.from(await (await get(repository, blobUrl(repository, digest), abortSignal, '*/*')).arrayBuffer())
	assertDigest(digest, createHash('sha256').update(content).digest('hex'))
	return content
}

/** A blob such as a layer, streamed to `file` and checked against its digest. */
export async function download(repository: Repository, digest: string, file: string, abortSignal: AbortSignal): Promise<void> {
	const response = await get(repository, blobUrl(repository, digest), abortSignal, '*/*')
	if (!response.body) throw new Error(`The blob ${digest} is empty.`)
	const hash = createHash('sha256')
	const hashing = new Transform({
		transform(chunk: Buffer, _encoding, done) {
			hash.update(chunk)
			done(null, chunk)
		},
	})
	await pipeline(Readable.fromWeb(response.body), hashing, createWriteStream(file), { signal: abortSignal })
	assertDigest(digest, hash.digest('hex'))
}

async function get(repository: Repository, url: string, abortSignal: AbortSignal, accept: string): Promise<Response> {
	const response = await fetch(url, { headers: { authorization: `Bearer ${repository.token}`, accept }, signal: abortSignal })
	if (!response.ok) throw new Error(`GET ${url}: ${String(response.status)} ${response.statusText}`)
	return response
}

function blobUrl(repository: Repository, digest: string): string {
	return `${dockerHubUrl}/v2/${repository.name}/blobs/${digest}`
}

function assertDigest(expected: string, sha256: string): void {
	if (expected !== `${digestPrefix}${sha256}`) throw new Error(`The blob ${expected} came in with the digest ${digestPrefix}${sha256}.`)
}
