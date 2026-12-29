import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ImageStart } from '@mesh-flow/sandbox-image'
import { z } from 'zod'
import { abortable } from '../abortable.mts'
import type { BackendLifetime } from '../backend-lifetime.mts'
import { assertBuiltImage, isBuiltImage } from '../built-image.mts'
import { hasErrorCode } from '../has-error-code.mts'
import { imageWorkQueue, type ImageWork } from '../image-work-queue.mts'
import { blob, download, openRepository, parseImage, platformManifest } from './docker-hub.mts'
import { ImageConfig } from './image-config.mts'
import { applyLayer } from './layer.mts'
import { unpackOciArchive } from './oci-archive.mts'
import { removeFolder } from './remove-folder.mts'

/** In the name of a folder a pull, import or removal is still working in, which no image is read from. */
const unfinishedFolderInfix = '.partial-'

/** How many random bytes tell one unfinished folder of an image from another. */
const unfinishedFolderNameBytes = 4

/** An unpacked image's root filesystem, in its folder. */
export const rootfsFolder = 'rootfs'

/**
 * What an unpacked image is, in its folder, written last, so a folder without it is never used. Next to
 * the root filesystem and not in it, where the image could have put a link that leads it elsewhere.
 */
export const imageInfoFile = 'image.json'

/** How many hex digits of the hash of an image's name tell its folder from another. */
const folderHashLength = 8

/** An unpacked image: its root filesystem and what its config says a process starts with. */
export interface Rootfs extends ImageStart {
	readonly path: string
}

/** What {@link imageInfoFile} holds. */
const ImageInfo = z.object({
	image: z.string(),
	environment: z.array(z.string()),
	workingDirectory: z.string(),
	user: z.string().optional(),
})
type ImageInfo = z.infer<typeof ImageInfo>

/**
 * The images a gVisor backend has unpacked. What happens to one image, a pull, an import or a
 * removal, happens one at a time, in the order it was asked for, so none of them works on a folder
 * another is changing. Each is shared work, stopped only by close, which waits for it to clean up;
 * a caller's signal only lets that caller go.
 */
export class RootfsCache {
	readonly #images: string
	readonly #lifetime: BackendLifetime
	/** Work on each image, after the sweep, in the order it was asked for. */
	readonly #queue: ImageWork
	#swept: Promise<void> | undefined

	constructor(images: string, lifetime: BackendLifetime) {
		this.#images = images
		this.#lifetime = lifetime
		this.#queue = imageWorkQueue(lifetime, () => this.#sweep())
	}

	/** The unpacked image, pulled first unless it's here. A built image is never pulled. */
	get(image: string, abortSignal: AbortSignal): Promise<Rootfs> {
		const prepare = isBuiltImage(image) ? existingBuiltRootfs : prepareRootfs
		return abortable(
			this.#queue(image, abortSignal, () => prepare(this.#images, image, this.#lifetime.closing)),
			abortSignal,
		)
	}

	/**
	 * Unpacks the image in an OCI archive as the built image `image`, unless it's here already. A
	 * built image's name is its build's own, so one by that name is always that build, and never
	 * replaced under a sandbox that runs on it.
	 */
	async import(archive: string, image: string, abortSignal: AbortSignal): Promise<void> {
		assertBuiltImage(image)
		await abortable(
			this.#queue(image, abortSignal, () => importRootfs(this.#images, archive, image, this.#lifetime.closing)),
			abortSignal,
		)
	}

	/** Whether `image` is unpacked here. */
	async has(image: string, abortSignal: AbortSignal): Promise<boolean> {
		abortSignal.throwIfAborted()
		return (await readImageInfo(imageDirectory(this.#images, image))) !== undefined
	}

	/** The built images unpacked here, by the name each was imported as. */
	async built(abortSignal: AbortSignal): Promise<readonly string[]> {
		abortSignal.throwIfAborted()
		if (!existsSync(this.#images)) return []
		const entries = await readdir(this.#images, { withFileTypes: true })
		const infos = await Promise.all(
			entries
				.filter((entry) => entry.isDirectory() && !entry.name.includes(unfinishedFolderInfix))
				.map((entry) => readImageInfo(path.join(this.#images, entry.name))),
		)
		return infos.flatMap((info) => (info !== undefined && isBuiltImage(info.image) ? [info.image] : []))
	}

	/**
	 * Removes an unpacked image, once what was asked for on it before is done. Removing one that is
	 * gone is fine.
	 */
	async remove(image: string, abortSignal: AbortSignal): Promise<void> {
		await abortable(
			this.#queue(image, abortSignal, () => removeRootfs(this.#images, image)),
			abortSignal,
		)
	}

	/**
	 * Clears what an import or a pull cut short left in the images folder, such as by a crash, once
	 * per cache: the image queue runs it before each piece of work, and every one after the first
	 * waits for the same sweep.
	 */
	#sweep(): Promise<void> {
		// A sweep that failed is tried again by the next piece of work, rather than failing them all.
		this.#swept ??= removeUnfinishedWork(this.#images).catch((error: unknown) => {
			this.#swept = undefined
			throw error
		})
		return this.#swept
	}
}

/** An image the engine built: there because it was imported, never pulled. */
async function existingBuiltRootfs(images: string, image: string): Promise<Rootfs> {
	const target = imageDirectory(images, image)
	const existing = await readImageInfo(target)
	if (existing === undefined) throw new Error(`The image ${image} was never imported here, or it was removed: deploy the app again.`)
	return rootfsOf(target, existing)
}

/** Unpacks an OCI archive as `image`, unless it's there already. */
function importRootfs(images: string, archive: string, image: string, abortSignal: AbortSignal): Promise<Rootfs> {
	return unpackOnce(images, image, (rootfs) => unpackOciArchive(archive, rootfs, abortSignal))
}

/**
 * Unpacks an image from Docker Hub into a root filesystem directory, without Docker, unless it's
 * already there.
 *
 * Enough for official images like `node:26-slim`: the manifest for this machine's architecture,
 * each layer in order, checked against its digest, and the config's `Env`, `WorkingDir` and `User`. Not
 * a general OCI implementation. Needs GNU tar. The files belong to the user the engine runs as.
 */
export function prepareRootfs(images: string, image: string, abortSignal: AbortSignal): Promise<Rootfs> {
	return unpackOnce(images, image, (rootfs) => pullInto(image, rootfs, abortSignal))
}

/** Pulls each layer of `image` from Docker Hub into the folder `rootfs`, and reads its config. */
async function pullInto(image: string, rootfs: string, abortSignal: AbortSignal): Promise<ImageStart> {
	const archive = `${rootfs}.tar`
	try {
		const { name, reference } = parseImage(image)
		const repository = await openRepository(name, abortSignal)
		const manifest = await platformManifest(repository, reference, abortSignal)
		for (const layer of manifest.layers) {
			await download(repository, layer.digest, archive, abortSignal)
			await applyLayer(archive, rootfs, abortSignal)
		}
		return ImageConfig.parse(JSON.parse((await blob(repository, manifest.config.digest, abortSignal)).toString('utf8')))
	} finally {
		await rm(archive, { force: true })
	}
}

/**
 * The image in its folder, unpacked by `unpack` unless it's there already. Unpacked in a folder next
 * to it that is renamed at the end, so one that stops halfway leaves nothing that looks finished.
 */
async function unpackOnce(images: string, image: string, unpack: (rootfs: string) => Promise<ImageStart>): Promise<Rootfs> {
	const target = imageDirectory(images, image)
	const existing = await readImageInfo(target)
	if (existing !== undefined) return rootfsOf(target, existing)
	const partial = `${target}${unfinishedFolderInfix}${randomBytes(unfinishedFolderNameBytes).toString('hex')}`
	try {
		const rootfs = path.join(partial, rootfsFolder)
		await mkdir(rootfs, { recursive: true })
		const start = await unpack(rootfs)
		const info: ImageInfo = { image, ...start, environment: [...start.environment] }
		await writeFile(path.join(partial, imageInfoFile), JSON.stringify(info))
		await removeFolder(target)
		await rename(partial, target)
		return rootfsOf(target, info)
	} finally {
		await removeFolder(partial)
	}
}

/** Renames an image's folder away and removes it, so a removal cut short leaves only what the sweep removes. */
async function removeRootfs(images: string, image: string): Promise<void> {
	const target = imageDirectory(images, image)
	const removing = `${target}${unfinishedFolderInfix}removing-${randomBytes(unfinishedFolderNameBytes).toString('hex')}`
	try {
		await rename(target, removing)
	} catch (error) {
		if (hasErrorCode(error, 'ENOENT')) return
		throw error
	}
	await removeFolder(removing)
}

/** The image unpacked in the folder `target`, with what its info says a process starts with. */
function rootfsOf(target: string, info: ImageInfo): Rootfs {
	return {
		path: path.join(target, rootfsFolder),
		environment: info.environment,
		workingDirectory: info.workingDirectory,
		...(info.user === undefined ? {} : { user: info.user }),
	}
}

/** The directory an image is unpacked into: readable, with a hash so no two images share one. */
export function imageDirectory(images: string, image: string): string {
	const hash = createHash('sha256').update(image).digest('hex').slice(0, folderHashLength)
	return path.join(images, `${image.replaceAll(/[^\w.-]/g, '_')}-${hash}`)
}

/** The info of the image unpacked in `target`. A missing or unreadable one means: unpack it again. */
async function readImageInfo(target: string): Promise<ImageInfo | undefined> {
	const file = path.join(target, imageInfoFile)
	if (!existsSync(file)) return undefined
	try {
		return ImageInfo.parse(JSON.parse(await readFile(file, 'utf8')))
	} catch {
		return undefined
	}
}

/** What a pull, import or removal that was killed left behind. Runs once, before the first work on any image. */
async function removeUnfinishedWork(images: string): Promise<void> {
	if (!existsSync(images)) return
	for (const entry of await readdir(images)) {
		if (!entry.includes(unfinishedFolderInfix)) continue
		// One that can't be removed only takes up space: its name is random, so nothing else needs it.
		await removeFolder(path.join(images, entry)).catch(() => undefined)
	}
}
