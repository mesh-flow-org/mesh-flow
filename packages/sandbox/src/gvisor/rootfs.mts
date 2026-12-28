import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { abortable } from '../abortable.mts'
import type { BackendLifetime } from '../backend-lifetime.mts'
import { isBuiltImage } from '../built-image.mts'
import { hasErrorCode } from '../has-error-code.mts'
import { blob, download, openRepository, parseImage, platformManifest } from './docker-hub.mts'
import { applyLayer } from './layer.mts'
import { unpackOciArchive } from './oci-archive.mts'

/** Written last into an unpacked image, so a directory without it is never used. */
export const imageMarker = '.mesh-flow-image'

/** An unpacked image: its root filesystem and what its config says a process starts with. */
export interface Rootfs {
	readonly path: string
	/** `KEY=value` entries from the image config, `PATH` among them. */
	readonly environment: readonly string[]
	readonly workingDirectory: string
}

/** What the marker holds. */
const ImageInfo = z.object({ image: z.string(), environment: z.array(z.string()), workingDirectory: z.string() })
type ImageInfo = z.infer<typeof ImageInfo>

const ImageConfig = z.object({
	config: z.object({ Env: z.array(z.string()).nullish(), WorkingDir: z.string().nullish() }).nullish(),
})

/**
 * The images a gVisor backend has unpacked. One pull per image at a time, shared by every caller
 * and stopped only by close, which waits for it to clean up.
 */
export class RootfsCache {
	readonly #images: string
	readonly #lifetime: BackendLifetime
	readonly #pulls = new Map<string, Promise<Rootfs>>()
	#swept: Promise<void> | undefined

	constructor(images: string, lifetime: BackendLifetime) {
		this.#images = images
		this.#lifetime = lifetime
	}

	get(image: string, abortSignal: AbortSignal): Promise<Rootfs> {
		const prepare = isBuiltImage(image) ? existingBuiltRootfs : prepareRootfs
		const pull = this.#pulls.get(image) ?? this.#start(image, () => prepare(this.#images, image, this.#lifetime.closing))
		return abortable(pull, abortSignal)
	}

	/**
	 * Unpacks the image in an OCI archive as the built image `image`, unless it's here already. A
	 * built image is named by the hash of what it was built from, so one by that name is always the
	 * same image, and never replaced under a sandbox that runs on it. One import per image at a time,
	 * shared by every caller and stopped only by close, as a pull is.
	 */
	async import(archive: string, image: string, abortSignal: AbortSignal): Promise<void> {
		if (!isBuiltImage(image)) throw new Error(`Only an image the engine built is imported, not ${image}.`)
		const inFlight = this.#pulls.get(image)
		if (inFlight !== undefined) {
			const leftIt = await abortable(inFlight, abortSignal).then(
				() => true,
				() => false,
			)
			abortSignal.throwIfAborted()
			if (leftIt) return
		}
		const importing = this.#pulls.get(image) ?? this.#start(image, () => importRootfs(this.#images, archive, image, this.#lifetime.closing))
		await abortable(importing, abortSignal)
	}

	/** Whether `image` is unpacked here. */
	async has(image: string, abortSignal: AbortSignal): Promise<boolean> {
		abortSignal.throwIfAborted()
		return (await readImageInfo(rootfsDirectory(this.#images, image))) !== undefined
	}

	/**
	 * Removes an unpacked image, after a pull or import of it that is still going. It's renamed away
	 * first, so a removal cut short leaves only what the sweep removes, never an image that looks finished.
	 */
	async remove(image: string, abortSignal: AbortSignal): Promise<void> {
		await this.#pulls.get(image)?.catch(() => undefined)
		this.#pulls.delete(image)
		abortSignal.throwIfAborted()
		const target = rootfsDirectory(this.#images, image)
		const removing = `${target}.partial-removing-${randomBytes(4).toString('hex')}`
		try {
			await rename(target, removing)
		} catch (error) {
			if (hasErrorCode(error, 'ENOENT')) return
			throw error
		}
		await rm(removing, { recursive: true, force: true })
	}

	/** Starts the pull or import of `image` after the sweep, kept for close, and shared until it fails. */
	#start(image: string, prepare: () => Promise<Rootfs>): Promise<Rootfs> {
		const pull = this.#lifetime.keep(this.#sweep().then(prepare))
		this.#pulls.set(image, pull)
		pull.catch(() => this.#pulls.delete(image))
		return pull
	}

	#sweep(): Promise<void> {
		this.#swept ??= removeUnfinishedPulls(this.#images)
		return this.#swept
	}
}

/** An image the engine built: there because it was imported, never pulled. */
async function existingBuiltRootfs(images: string, image: string): Promise<Rootfs> {
	const target = rootfsDirectory(images, image)
	const existing = await readImageInfo(target)
	if (existing === undefined) throw new Error(`The image ${image} was never imported here, or it was removed: deploy the app again.`)
	return rootfsOf(target, existing)
}

/** Unpacks an OCI archive next to the target and renames it at the end, as a pull does, unless it's there already. */
async function importRootfs(images: string, archive: string, image: string, abortSignal: AbortSignal): Promise<Rootfs> {
	const target = rootfsDirectory(images, image)
	const existing = await readImageInfo(target)
	if (existing !== undefined) return rootfsOf(target, existing)
	const partial = `${target}.partial-${randomBytes(4).toString('hex')}`
	try {
		await mkdir(partial, { recursive: true })
		const start = await unpackOciArchive(archive, partial, abortSignal)
		const info: ImageInfo = { image, environment: [...start.environment], workingDirectory: start.workingDirectory }
		await writeFile(path.join(partial, imageMarker), JSON.stringify(info))
		await rm(target, { recursive: true, force: true })
		await rename(partial, target)
		return rootfsOf(target, info)
	} finally {
		await rm(partial, { recursive: true, force: true })
	}
}

/** The directory an image is unpacked into: readable, with a hash so no two images share one. */
export function rootfsDirectory(images: string, image: string): string {
	const hash = createHash('sha256').update(image).digest('hex').slice(0, 8)
	return path.join(images, `${image.replaceAll(/[^\w.-]/g, '_')}-${hash}`)
}

/**
 * Unpacks an image from Docker Hub into a root filesystem directory, without Docker, unless it's
 * already there.
 *
 * Enough for official images like `node:26-slim`: the manifest for this machine's architecture,
 * each layer in order, checked against its digest, and the config's `Env` and `WorkingDir`. Not a
 * general OCI implementation. Needs GNU tar. The files belong to the user the engine runs as.
 */
export async function prepareRootfs(images: string, image: string, abortSignal: AbortSignal): Promise<Rootfs> {
	const target = rootfsDirectory(images, image)
	const existing = await readImageInfo(target)
	if (existing !== undefined) return rootfsOf(target, existing)

	// Unpacked next to the target and renamed at the end, so a pull that stops halfway leaves
	// nothing that looks finished.
	const partial = `${target}.partial-${randomBytes(4).toString('hex')}`
	const archive = `${partial}.tar`
	try {
		await mkdir(partial, { recursive: true })
		const { name, reference } = parseImage(image)
		const repository = await openRepository(name, abortSignal)
		const manifest = await platformManifest(repository, reference, abortSignal)
		for (const layer of manifest.layers) {
			await download(repository, layer.digest, archive, abortSignal)
			await applyLayer(archive, partial, abortSignal)
		}
		const { config } = ImageConfig.parse(JSON.parse((await blob(repository, manifest.config.digest, abortSignal)).toString('utf8')))
		const info: ImageInfo = { image, environment: config?.Env ?? [], workingDirectory: nonEmpty(config?.WorkingDir) ?? '/' }
		await writeFile(path.join(partial, imageMarker), JSON.stringify(info))
		await rm(target, { recursive: true, force: true })
		await rename(partial, target)
		return rootfsOf(target, info)
	} finally {
		await rm(partial, { recursive: true, force: true })
		await rm(archive, { force: true })
	}
}

function rootfsOf(target: string, info: ImageInfo): Rootfs {
	return { path: target, environment: info.environment, workingDirectory: info.workingDirectory }
}

/** Image configs leave `WorkingDir` out, or set it to `''`, when it's the root. */
function nonEmpty(value: string | null | undefined): string | undefined {
	return value === null || value === '' ? undefined : value
}

/** The marker of an unpacked image. A missing or unreadable one means: unpack it again. */
async function readImageInfo(target: string): Promise<ImageInfo | undefined> {
	const marker = path.join(target, imageMarker)
	if (!existsSync(marker)) return undefined
	try {
		return ImageInfo.parse(JSON.parse(await readFile(marker, 'utf8')))
	} catch {
		return undefined
	}
}

/** What a pull that was killed left behind. Runs once, before the first pull of a backend. */
async function removeUnfinishedPulls(images: string): Promise<void> {
	if (!existsSync(images)) return
	for (const entry of await readdir(images)) {
		if (entry.includes('.partial-')) await rm(path.join(images, entry), { recursive: true, force: true })
	}
}
