import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { appImageContext, appImageDockerfile, appImageFolder, type AppManifest } from '@mesh-flow/protocol'
import { abortable, builtImageReference, SandboxSpecification, type SandboxBackend } from '@mesh-flow/sandbox'
import { baseImageDigest, buildImageWith, findImageBuilder, readDockerfile, type BaseImageDigest } from '@mesh-flow/sandbox-image'
import * as tar from 'tar'
import { EngineError } from '../engine/engine-error.mts'
import { messageOf } from '../errors.mts'
import { fanOut } from '../fan-out.mts'
import { checkNode } from './check-node.mts'

/** Builds an image from a Dockerfile and its build context into an OCI archive at `out`. */
export type ImageBuild = (options: {
	readonly dockerfile: string
	readonly context: string
	readonly out: string
	/** What the app's sandbox gets, for a build that runs in one. */
	readonly cpus: number
	readonly memoryMb: number
	readonly log: (line: string) => void
	readonly abortSignal: AbortSignal
}) => Promise<void>

/** A sandbox image being built, for as long as it is. */
export interface ImageBuilding {
	/** When the build started, as an ISO time. */
	readonly since: string
}

/** What {@link SandboxImages.prepare} takes besides the app. */
export interface PrepareOptions {
	/** Build the image even when one from the same source is there: for what its hash can't see, such as a `RUN curl`. */
	readonly rebuild?: boolean
}

/** The sandbox images of deployed apps: built from their Dockerfiles, and what's being built now. */
export interface SandboxImages {
	/**
	 * The sandbox a run of the app in `tarball` gets. For an image on a registry that's the image as
	 * the app names it. For a Dockerfile, it's the image built from it, which is built and imported
	 * into the backend first unless one from the same Dockerfile, files and base image is there.
	 */
	readonly prepare: (
		tarball: string,
		manifest: AppManifest,
		options: PrepareOptions,
		abortSignal: AbortSignal,
	) => Promise<SandboxSpecification>
	/** The build under way, if one is. */
	readonly building: () => ImageBuilding | undefined
	/** Calls `listener` each time a build starts or ends, until `abortSignal` aborts. */
	readonly onChange: (listener: () => void, abortSignal: AbortSignal) => void
	/**
	 * Removes the built images the backend has that aren't in `inUse`. Never throws: an image it
	 * can't remove is reported to the log, and the next removal tries it again.
	 */
	readonly removeUnused: (inUse: ReadonlySet<string>, abortSignal: AbortSignal) => Promise<void>
}

/** What {@link sandboxImages} works with. */
export interface SandboxImagesOptions {
	/** The backend the images are imported into and checked on. */
	readonly backend: SandboxBackend
	/** A folder of its own for builds in progress; emptied as each one ends. */
	readonly scratch: string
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
}

/** Docker or Podman, whichever answers here, and otherwise the backend's own builder. */
function defaultBuild(backend: SandboxBackend, log: (message: string) => void) {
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
 * unless asked to rebuild. A built image has to run Node.js 26 or newer, or the deploy fails.
 */
export function sandboxImages(options: SandboxImagesOptions): SandboxImages {
	const { backend, log } = options
	const findBuild = options.findBuild ?? defaultBuild(backend, log)
	const lookUpDigest = options.baseDigest ?? baseImageDigest
	const now = options.now ?? (() => new Date())
	const changes = fanOut<undefined>()
	let building: ImageBuilding | undefined
	// What a build left when the engine stopped halfway: one engine per home, so nothing else uses it.
	let swept: Promise<void> | undefined

	const prepare: SandboxImages['prepare'] = async (tarball, manifest, prepareOptions, abortSignal) => {
		const { sandbox } = manifest.description
		if (!('dockerfile' in sandbox)) return SandboxSpecification.parse(sandbox)
		const resources = { cpus: sandbox.cpus, memoryMb: sandbox.memoryMb }
		if (manifest.imageSource === undefined)
			throw new EngineError('invalid', `The app's ${appImageFolder} folder is missing: build it again.`)
		swept ??= rm(options.scratch, { recursive: true, force: true })
		await swept
		const work = path.join(options.scratch, randomBytes(6).toString('hex'))
		await mkdir(work, { recursive: true })
		try {
			const dockerfile = await unpackImageSource(tarball, work, abortSignal)
			const base = await lookUpDigest(dockerfile.base, abortSignal)
			if (!base.success) log(`${base.problem} The sandbox image is built again only when its Dockerfile or files change.`)
			const key = createHash('sha256')
				.update(`${manifest.imageSource.hash}\n${base.success ? base.digest : dockerfile.base}`)
				.digest('hex')
			const specification: SandboxSpecification = { image: builtImageReference(key), ...resources }
			if (prepareOptions.rebuild !== true && (await backend.hasImage(specification.image, abortSignal))) return specification
			const build = await findBuild(abortSignal)
			building = { since: now().toISOString() }
			changes.announce(undefined)
			try {
				log(`Building the sandbox image from ${sandbox.dockerfile.path}.`)
				const archive = path.join(work, 'image.tar')
				const contextFolder = path.join(work, appImageContext)
				await mkdir(contextFolder, { recursive: true })
				// A tool that ignores the abort doesn't hold up a shutdown: it's left to finish on its own.
				await abortable(
					build({ dockerfile: path.join(work, appImageDockerfile), context: contextFolder, out: archive, ...resources, log, abortSignal }),
					abortSignal,
				)
				await backend.importImage(archive, specification.image, abortSignal)
				const problem = await checkNode(backend, specification, abortSignal)
				if (problem !== undefined) {
					await backend.removeImage(specification.image, abortSignal)
					throw new EngineError('invalid', problem)
				}
				log(`Built the sandbox image ${specification.image}.`)
				return specification
			} finally {
				building = undefined
				changes.announce(undefined)
			}
		} finally {
			await rm(work, { recursive: true, force: true })
		}
	}

	const removeUnused: SandboxImages['removeUnused'] = async (inUse, abortSignal) => {
		const images = await abortable(backend.builtImages(abortSignal), abortSignal).catch((error: unknown) => {
			if (!abortSignal.aborted) log(`Listing the sandbox images failed, so unused ones are removed later: ${messageOf(error)}`)
			return []
		})
		for (const image of images.filter((listed) => !inUse.has(listed))) {
			try {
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
		onChange: (listener, abortSignal) => {
			changes.onChange(listener, abortSignal)
		},
		removeUnused,
	}
}

/** Unpacks what the image is built from out of the app's tarball into `work`, and reads its Dockerfile. */
async function unpackImageSource(tarball: string, work: string, abortSignal: AbortSignal) {
	abortSignal.throwIfAborted()
	await tar.x({ file: tarball, cwd: work, filter: (entry) => entry.replace(/^\.\//, '').startsWith(`${appImageFolder}/`) })
	const text = await readFile(path.join(work, appImageDockerfile), { encoding: 'utf8', signal: abortSignal }).catch(() => undefined)
	if (text === undefined) throw new EngineError('invalid', `The app has no ${appImageDockerfile}: build it again.`)
	const reading = readDockerfile(text)
	if (!reading.success) throw new EngineError('invalid', `The app's Dockerfile can't be built:\n${reading.problems.join('\n')}`)
	return reading.dockerfile
}
