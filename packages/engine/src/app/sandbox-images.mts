import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { replaceFile } from '@mesh-flow/gateway'
import { appImageContext, appImageDockerfile, appImageFolder, isDockerfileSandbox, type AppManifest } from '@mesh-flow/protocol'
import { abortable, builtImageReference, SandboxSpecification, type BackendImageBuild, type SandboxBackend } from '@mesh-flow/sandbox'
import {
	baseImageDigest,
	buildImageWith,
	findImageBuilder,
	internetOnly,
	readDockerfile,
	startBuildProxy,
	type BaseImageDigest,
	type CheckDestination,
} from '@mesh-flow/sandbox-image'
import * as tar from 'tar'
import { z } from 'zod'
import type { ImageBuilding } from '../control/control-client.mts'
import { EngineError } from '../engine/engine-error.mts'
import { defaultSandboxLayout, type SandboxLayout } from '../engine/sandbox-layout.mts'
import { hasErrorCode, messageOf } from '../errors.mts'
import { fanOut } from '../fan-out.mts'
import { checkSandboxImage } from './check-sandbox-image.mts'
import type { DeployOptions } from './deployment.mts'

/** What the folder of a build's proxy socket is called, before its random part. */
const proxyFolderPrefix = 'mesh-flow-build-proxy-'

/** Builds an image from a Dockerfile and its build context into an OCI archive, in a sandbox as big as the app's. */
export type ImageBuild = (options: BackendImageBuild) => Promise<void>

/** The sandbox images of deployed apps: built from their Dockerfiles, and what's being built now. */
export interface SandboxImages {
	/**
	 * The sandbox a run of the app in `tarball` gets. For an image on a registry that's the image as
	 * the app names it. For a Dockerfile, it's the image built from it, which is built, imported into
	 * the backend and checked first, unless one from the same Dockerfile, files and base image is
	 * there and `rebuild` doesn't ask for a new one.
	 */
	readonly prepare: (
		tarball: string,
		manifest: AppManifest,
		options: DeployOptions,
		abortSignal: AbortSignal,
	) => Promise<SandboxSpecification>
	/** The build under way, if one is. */
	readonly building: () => ImageBuilding | undefined
	/** Calls `listener` each time a build starts or ends, until `abortSignal` aborts. */
	readonly onBuildingChange: (listener: () => void, abortSignal: AbortSignal) => void
	/**
	 * Removes the built images the backend has for which `isInUse` says no, asked again right before
	 * each one. Never rejects: an image it can't remove is reported to the log, and the next removal
	 * tries it again.
	 */
	readonly removeUnused: (isInUse: (image: string) => boolean, abortSignal: AbortSignal) => Promise<void>
}

/** What {@link sandboxImages} works with. */
export interface SandboxImagesOptions {
	/** The backend the images are imported into and checked on. */
	readonly backend: SandboxBackend
	/** A folder of its own: builds in progress, emptied as each one ends, and the images built so far. */
	readonly folder: string
	readonly log: (message: string) => void
	/**
	 * How an image is built here. Default: Docker or Podman, whichever answers, looked up at each
	 * build, and the backend's own builder when neither does.
	 */
	readonly findBuild?: (abortSignal: AbortSignal) => Promise<ImageBuild>
	/** How a base image's current digest is looked up. Default: its registry. */
	readonly baseDigest?: (image: string, abortSignal: AbortSignal) => Promise<BaseImageDigest>
	/** The clock. Default: the system's. */
	readonly now?: () => Date
	/**
	 * Whether a build step may reach a destination, through the build proxy that is a build's only
	 * way out. Default: the internet, and nothing on this machine or its local networks.
	 */
	readonly checkDestination?: CheckDestination
	/** Where the engine puts things inside a sandbox, which a built image's user has to be able to write. Default: the engine's default layout. */
	readonly layout?: SandboxLayout
}

/** An image built from one source: what it's called, and the base image digest it was built on. */
const BuiltImage = z.object({ reference: z.string(), baseDigest: z.string().optional() })
type BuiltImage = z.infer<typeof BuiltImage>

/** The images built so far, by the hash of their source. */
const BuiltImages = z.record(z.string(), BuiltImage)
type BuiltImages = z.infer<typeof BuiltImages>

/** Where the images built so far are written, in the folder of {@link SandboxImagesOptions}. */
export const builtImagesFile = 'built-images.json'

/** The folder builds in progress work in, in the folder of {@link SandboxImagesOptions}. */
const buildsFolder = 'builds'

/** The file a build writes its image to, in its work folder. */
const archiveFile = 'image.tar'

/** How many random bytes name a build's work folder. */
const workFolderNameBytes = 6

/** How many random bytes name a built image: each build its own, so a rebuild never replaces an image runs use. */
const imageNameBytes = 16

/** How long removing an image that failed its check may take, also once the deploy was cut short. */
const removeTimeout = duration.of('1m')

/** Docker or Podman, whichever answers here, and otherwise the backend's own builder. */
function defaultBuild(backend: SandboxBackend, log: (message: string) => void): (abortSignal: AbortSignal) => Promise<ImageBuild> {
	return async (abortSignal: AbortSignal): Promise<ImageBuild> => {
		const tool = await findImageBuilder(abortSignal)
		if (tool !== undefined) return (options) => buildImageWith({ ...options, tool })
		log(`There is no Docker or Podman here, so the ${backend.name} backend builds the image itself.`)
		return (options) => backend.buildImage(options)
	}
}

/**
 * Builds the sandbox images of Dockerfile apps on deploy, one at a time, and imports them into the
 * backend. An image is known by the hash of its Dockerfile and files, from the build, and the digest
 * its base image's tag points at now, so it's built again when either changes and never otherwise,
 * unless asked to rebuild. When the digest can't be looked up, the last image built from the same
 * Dockerfile and files is used. A built image has to run Node.js 26 or newer, or the deploy fails.
 */
export function sandboxImages(options: SandboxImagesOptions): SandboxImages {
	const { backend, log } = options
	const findBuild = options.findBuild ?? defaultBuild(backend, log)
	const lookUpDigest = options.baseDigest ?? baseImageDigest
	const now = options.now ?? (() => new Date())
	const checkDestination = options.checkDestination ?? internetOnly
	const layout = options.layout ?? defaultSandboxLayout
	const changes = fanOut<undefined>()
	const builds = path.join(options.folder, buildsFolder)
	const recordFile = path.join(options.folder, builtImagesFile)
	let building: ImageBuilding | undefined
	// What a build left when the engine stopped halfway: one engine per home, so nothing else uses it.
	let swept: Promise<void> | undefined

	const sweep = (): Promise<void> => {
		swept ??= rm(builds, { recursive: true, force: true }).catch((error: unknown) => {
			swept = undefined
			throw error
		})
		return swept
	}

	const prepare: SandboxImages['prepare'] = async (tarball, manifest, prepareOptions, abortSignal) => {
		const { sandbox } = manifest.description
		if (!isDockerfileSandbox(sandbox)) return SandboxSpecification.parse(sandbox)
		const resources = { cpus: sandbox.cpus, memoryMb: sandbox.memoryMb }
		const { imageSource } = manifest
		if (imageSource === undefined) throw new EngineError('invalid', `The app's ${appImageFolder} folder is missing: build it again.`)
		if (backend.name === 'e2b') {
			throw new EngineError(
				'unavailable',
				"E2B builds its templates from the Dockerfile itself, which mesh-flow doesn't do yet: a Dockerfile app can't deploy on it.",
			)
		}
		await sweep()
		const workFolder = path.join(builds, randomBytes(workFolderNameBytes).toString('hex'))
		await mkdir(workFolder, { recursive: true })
		try {
			const dockerfile = await unpackImageSource(tarball, workFolder, abortSignal)
			const base = await lookUpDigest(dockerfile.base, abortSignal)
			const baseDigest = base.success ? base.digest : undefined
			const built = await readBuiltImages(recordFile, log, abortSignal)
			const last = built[imageSource.hash]
			const reusable = last !== undefined && (baseDigest === undefined || last.baseDigest === baseDigest)
			if (prepareOptions.rebuild !== true && reusable && (await backend.hasImage(last.reference, abortSignal))) {
				if (!base.success) log(`${base.problem} The sandbox image built before from the same Dockerfile and files is used.`)
				return { image: last.reference, ...resources }
			}
			if (!base.success) log(`${base.problem} The sandbox image is built on the base image as its tag stands.`)
			const build = await findBuild(abortSignal)
			building = { since: now().toISOString() }
			changes.announce(undefined)
			try {
				log(`Building the sandbox image from ${sandbox.dockerfile.path}.`)
				const specification: SandboxSpecification = {
					image: builtImageReference(randomBytes(imageNameBytes).toString('hex')),
					...resources,
				}
				const archive = path.join(workFolder, archiveFile)
				const contextFolder = path.join(workFolder, appImageContext)
				await mkdir(contextFolder, { recursive: true })
				// Its socket's folder is short, right in the system's temporary folder: Unix socket paths are.
				const proxyFolder = await mkdtemp(path.join(tmpdir(), proxyFolderPrefix))
				const proxy = await startBuildProxy({ folder: proxyFolder, check: checkDestination, log, abortSignal })
				try {
					// A tool that ignores the abort doesn't hold up a shutdown: it's left to finish on its own.
					await abortable(
						build({
							dockerfile: path.join(workFolder, appImageDockerfile),
							context: contextFolder,
							archive,
							...(baseDigest === undefined ? {} : { baseDigest }),
							...resources,
							proxy,
							log,
							abortSignal,
						}),
						abortSignal,
					)
				} finally {
					await proxy.close()
					await rm(proxyFolder, { recursive: true, force: true })
				}
				const record: BuiltImage = { reference: specification.image, ...(baseDigest === undefined ? {} : { baseDigest }) }
				const remember = () =>
					replaceFile(recordFile, JSON.stringify({ ...built, [imageSource.hash]: record }, null, '\t'), { abortSignal })
				await importChecked({ backend, archive, specification, remember, layout, abortSignal })
				log(`Built the sandbox image ${specification.image}.`)
				return specification
			} finally {
				building = undefined
				changes.announce(undefined)
			}
		} finally {
			await rm(workFolder, { recursive: true, force: true })
		}
	}

	const removeUnused: SandboxImages['removeUnused'] = async (isInUse, abortSignal) => {
		const images = await abortable(backend.builtImages(abortSignal), abortSignal).catch((error: unknown) => {
			if (!abortSignal.aborted) log(`Listing the sandbox images failed, so unused ones are removed later: ${messageOf(error)}`)
			return []
		})
		for (const image of images) {
			if (isInUse(image)) continue
			try {
				abortSignal.throwIfAborted()
				await abortable(backend.removeImage(image, abortSignal), abortSignal)
				log(`Removed the sandbox image ${image}: no deployed version or run uses it.`)
			} catch (error) {
				if (abortSignal.aborted) return
				log(`Removing the sandbox image ${image} failed, so it's tried again later: ${messageOf(error)}`)
			}
		}
	}

	return {
		prepare,
		building: () => building,
		onBuildingChange: (listener, abortSignal) => {
			changes.onChange(listener, abortSignal)
		},
		removeUnused,
	}
}

/** What {@link importChecked} imports, and how it remembers an image that passed. */
interface ImportCheckedOptions {
	readonly backend: SandboxBackend
	readonly archive: string
	readonly specification: SandboxSpecification
	readonly remember: () => Promise<void>
	readonly layout: SandboxLayout
	readonly abortSignal: AbortSignal
}

/**
 * Imports the image in `archive`, checks it as {@link checkSandboxImage} does, and remembers it. An image that fails the
 * check, or whose import, check or record doesn't finish, is removed again, so it's never taken for
 * one that passed, nor left behind with nothing that names it.
 */
async function importChecked({ backend, archive, specification, remember, layout, abortSignal }: ImportCheckedOptions): Promise<void> {
	try {
		await backend.importImage(archive, specification.image, abortSignal)
		const problem = await checkSandboxImage(backend, specification, layout, abortSignal)
		if (problem !== undefined) throw new EngineError('invalid', problem)
		await remember()
	} catch (error) {
		await backend.removeImage(specification.image, removeTimeout.toAbortSignal()).catch(() => undefined)
		throw error
	}
}

/**
 * The images built so far, by the hash of their source. None when nothing was built yet, or when
 * the record can't be read: it only saves builds, so the images are built again and it's written anew.
 */
async function readBuiltImages(file: string, log: (message: string) => void, abortSignal: AbortSignal): Promise<BuiltImages> {
	try {
		return BuiltImages.parse(JSON.parse(await readFile(file, { encoding: 'utf8', signal: abortSignal })))
	} catch (error) {
		abortSignal.throwIfAborted()
		if (!hasErrorCode(error, 'ENOENT')) log(`The record of built sandbox images can't be read, so they're built again: ${messageOf(error)}`)
		return {}
	}
}

/** Unpacks what the image is built from out of the app's tarball into `workFolder`, and reads its Dockerfile. */
async function unpackImageSource(tarball: string, workFolder: string, abortSignal: AbortSignal) {
	abortSignal.throwIfAborted()
	await tar.x({ file: tarball, cwd: workFolder, filter: (entry) => entry.replace(/^\.\//, '').startsWith(`${appImageFolder}/`) })
	const text = await readFile(path.join(workFolder, appImageDockerfile), { encoding: 'utf8', signal: abortSignal }).catch(() => undefined)
	if (text === undefined) throw new EngineError('invalid', `The app has no ${appImageDockerfile}: build it again.`)
	const reading = readDockerfile(text)
	if (!reading.success) throw new EngineError('invalid', `The app's Dockerfile can't be built:\n${reading.problems.join('\n')}`)
	return reading.dockerfile
}
