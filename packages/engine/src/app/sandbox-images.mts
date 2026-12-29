import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { replaceFile } from '@mesh-flow/gateway'
import {
	appImageContext,
	appImageDockerfile,
	appImageFolder,
	isDockerfileSandbox,
	type AppManifest,
	type BuildNetworkRule,
	type DockerfileSandboxDescription,
} from '@mesh-flow/protocol'
import { abortable, builtImageReference, SandboxSpecification, type BackendImageBuild, type SandboxBackend } from '@mesh-flow/sandbox'
import {
	baseImageDigest,
	contextFileMode,
	contextFolderMode,
	internetOnly,
	readDockerfile,
	startBuildProxy,
	type BaseImageDigest,
	type Dockerfile,
} from '@mesh-flow/sandbox-image'
import * as tar from 'tar'
import { z } from 'zod'
import type { ImageBuilding } from '../control/image-building.mts'
import { EngineError } from '../engine/engine-error.mts'
import { defaultSandboxLayout, type SandboxLayout } from '../engine/sandbox-layout.mts'
import { hasErrorCode, messageOf } from '../errors.mts'
import { fanOut } from '../fan-out.mts'
import { buildNetworkCheck } from './build-network-check.mts'
import { checkSandboxImage } from './check-sandbox-image.mts'
import type { DeployOptions } from './deployment.mts'

/** Builds an image from a Dockerfile and its build context into an OCI archive, in a sandbox as big as the app's. */
export type BuildImage = (options: BackendImageBuild) => Promise<void>

/** The sandbox images of deployed apps: built from their Dockerfiles, and what's being built now. */
export interface SandboxImages {
	/**
	 * The sandbox a run of the app in `tarball` gets. For an image on a registry that's the image as
	 * the app names it. For a Dockerfile, it's the image built from it, which is built, imported into
	 * the backend and checked first, unless one from the same Dockerfile, files, base image and
	 * network is there and `rebuild` doesn't ask for a new one.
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
	/** A folder of its own: builds in progress, cleared as each one starts and ends, and the images built so far. */
	readonly folder: string
	/** Where each build's output, and what went wrong, is reported. */
	readonly log: (message: string) => void
	/**
	 * A stand-in for the backend's own builder, for tests. Default: `backend.buildImage`, so a build
	 * is the same on every machine and reaches the network only through the build proxy.
	 */
	readonly build?: BuildImage
	/** How a base image's current digest is looked up. Default: its registry. */
	readonly lookUpBaseDigest?: (image: string, abortSignal: AbortSignal) => Promise<BaseImageDigest>
	/** The clock. Default: the system's. */
	readonly now?: () => Date
	/** Where the engine puts things inside a sandbox, which a built image's user has to be able to write. Default: the engine's default layout. */
	readonly layout?: SandboxLayout
}

/** An image built from one source: what it's called, the base image digest it was built on, and the network rules. */
const BuiltImage = z.object({
	reference: z.string(),
	baseDigest: z.string().optional(),
	/** The network rules it was built with, as JSON: a build under other rules may have fetched otherwise. */
	network: z.string(),
})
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

/**
 * How many distinct refusals a failed build's error shows: enough to say what the build wanted,
 * with the rest only counted.
 */
export const shownRefusals = 20

/** How often removing a build folder is tried again, when a tool that ignored an abort still writes in it. */
const removeMaxRetries = 3

/** How long removing an image that didn't pass may take, also once the deploy was cut short. */
const removeTimeout = duration.of('1m')

/**
 * Builds the sandbox images of Dockerfile apps on deploy, one at a time, and imports them into the
 * backend. An image is known by the hash of its Dockerfile and files, from the build, the digest
 * its base image's tag points at now and its `build.network`, so it's built again when any of them
 * changes and never otherwise, unless asked to rebuild. When the digest can't be looked up, the
 * last image built from the same Dockerfile, files and network is used. A built image has to run
 * Node.js 26 or newer, or the deploy fails.
 */
export function sandboxImages(options: SandboxImagesOptions): SandboxImages {
	const { backend, log } = options
	const build = options.build ?? ((request) => backend.buildImage(request))
	const lookUpBaseDigest = options.lookUpBaseDigest ?? baseImageDigest
	const now = options.now ?? (() => new Date())
	const layout = options.layout ?? defaultSandboxLayout
	const changes = fanOut<undefined>()
	const buildsRoot = path.join(options.folder, buildsFolder)
	const recordFile = path.join(options.folder, builtImagesFile)
	let building: ImageBuilding | undefined

	/** Builds the image in `workFolder`, imports and checks it, and remembers it with `remember`. */
	const buildImported = async ({
		sandbox,
		workFolder,
		remember,
		baseDigest,
		network,
		resources,
		abortSignal,
	}: BuildImportedOptions): Promise<SandboxSpecification> => {
		log(`Building the sandbox image from ${sandbox.dockerfile.path}.`)
		const specification: SandboxSpecification = {
			image: builtImageReference(randomBytes(imageNameBytes).toString('hex')),
			...resources,
		}
		const archive = path.join(workFolder, archiveFile)
		const contextFolder = path.join(workFolder, appImageContext)
		await mkdir(contextFolder, { recursive: true })
		const proxy = await startBuildProxy({
			checkHost: buildNetworkCheck(sandbox.network),
			checkDestination: internetOnly,
			log,
			abortSignal,
		})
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
			).catch((error: unknown) => {
				throw withRefusals(error, proxy.refusals(), abortSignal)
			})
		} finally {
			await proxy.close()
		}
		const record: BuiltImage = { reference: specification.image, ...(baseDigest === undefined ? {} : { baseDigest }), network }
		await importChecked({ backend, archive, specification, remember: () => remember(record), layout, abortSignal })
		log(`Built the sandbox image ${specification.image}.`)
		return specification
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
		// Prepares run one at a time, and one engine per home: whatever is here was left by a build
		// that the engine stopped halfway, or cut short while its tool kept writing.
		await rm(buildsRoot, { recursive: true, force: true, maxRetries: removeMaxRetries })
		const workFolder = path.join(buildsRoot, randomBytes(workFolderNameBytes).toString('hex'))
		await mkdir(workFolder, { recursive: true })
		try {
			const dockerfile = await unpackImageSource(tarball, workFolder, abortSignal)
			const base = await lookUpBaseDigest(dockerfile.base, abortSignal)
			const baseDigest = base.success ? base.digest : undefined
			const builtImages = await readBuiltImages(recordFile, log, abortSignal)
			const builtBefore = builtImages[imageSource.hash]
			const network = networkKey(sandbox.network)
			const reusable = builtBefore?.network === network && (baseDigest === undefined || builtBefore.baseDigest === baseDigest)
			if (prepareOptions.rebuild !== true && reusable && (await backend.hasImage(builtBefore.reference, abortSignal))) {
				if (!base.success) log(`${base.problem} The sandbox image built before from the same Dockerfile, files and network is used.`)
				return { image: builtBefore.reference, ...resources }
			}
			if (!base.success) log(`${base.problem} The sandbox image is built on the base image as its tag stands.`)
			building = { since: now().toISOString() }
			changes.announce(undefined)
			try {
				return await buildImported({
					sandbox,
					workFolder,
					remember: (record) =>
						replaceFile(recordFile, JSON.stringify({ ...builtImages, [imageSource.hash]: record }, null, '\t'), { abortSignal }),
					...(baseDigest === undefined ? {} : { baseDigest }),
					network,
					resources,
					abortSignal,
				})
			} finally {
				building = undefined
				changes.announce(undefined)
			}
		} finally {
			// A tool that ignores the abort may still write here: retry, and never hide the deploy's own error.
			await rm(workFolder, { recursive: true, force: true, maxRetries: removeMaxRetries }).catch((error: unknown) => {
				log(`Removing the build folder ${workFolder} failed, so the next deploy removes it: ${messageOf(error)}`)
			})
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

/** What one build of {@link sandboxImages} takes. */
interface BuildImportedOptions {
	readonly sandbox: DockerfileSandboxDescription
	/** The build's own folder, with the image source unpacked in it. */
	readonly workFolder: string
	/** Writes the record of the image, once it passed. */
	readonly remember: (record: BuiltImage) => Promise<void>
	/** The digest the base image is pinned to, when it could be looked up. */
	readonly baseDigest?: string
	/** The network rules, as JSON, which the image's record keeps. */
	readonly network: string
	/** The CPUs and memory the sandbox gets. */
	readonly resources: Pick<SandboxSpecification, 'cpus' | 'memoryMb'>
	readonly abortSignal: AbortSignal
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

/**
 * Gives what's in the unpacked build context the modes git keeps: they go in the image, and would
 * otherwise depend on the umask here and where the app was built.
 */
async function setContextModes(contextFolder: string, abortSignal: AbortSignal): Promise<void> {
	const entries = await readdir(contextFolder, { recursive: true, withFileTypes: true }).catch((error: unknown) => {
		// A Dockerfile without a COPY has no context.
		if (hasErrorCode(error, 'ENOENT')) return []
		throw error
	})
	for (const entry of entries) {
		abortSignal.throwIfAborted()
		const absolute = path.join(entry.parentPath, entry.name)
		if (entry.isDirectory()) await chmod(absolute, contextFolderMode)
		else if (entry.isFile()) await chmod(absolute, contextFileMode((await stat(absolute)).mode))
	}
}

/** Unpacks what the image is built from out of the app's tarball into `workFolder`, and reads its Dockerfile. */
async function unpackImageSource(tarball: string, workFolder: string, abortSignal: AbortSignal): Promise<Dockerfile> {
	abortSignal.throwIfAborted()
	await tar.x({ file: tarball, cwd: workFolder, filter: (entry) => entry.replace(/^\.\//, '').startsWith(`${appImageFolder}/`) })
	await setContextModes(path.join(workFolder, appImageContext), abortSignal)
	const text = await readFile(path.join(workFolder, appImageDockerfile), { encoding: 'utf8', signal: abortSignal }).catch(
		(error: unknown) => {
			abortSignal.throwIfAborted()
			if (hasErrorCode(error, 'ENOENT') || hasErrorCode(error, 'EISDIR')) return undefined
			throw error
		},
	)
	if (text === undefined) throw new EngineError('invalid', `The app has no ${appImageDockerfile}: build it again.`)
	const reading = readDockerfile(text)
	if (!reading.success) throw new EngineError('invalid', `The app's Dockerfile can't be built:\n${reading.problems.join('\n')}`)
	return reading.dockerfile
}

/**
 * `error`, with what the build's network refused added to its message, each refusal once and at
 * most {@link shownRefusals} of them: a step that fails for want of a host says so only as a failed
 * download, and one that retries is refused the same way each time. An abort stays as it is.
 */
function withRefusals(error: unknown, refusals: readonly string[], abortSignal: AbortSignal): unknown {
	if (abortSignal.aborted || refusals.length === 0) return error
	const distinct = [...new Set(refusals)]
	const shown = distinct.slice(0, shownRefusals)
	const more = distinct.length - shown.length
	const lines = more === 0 ? shown : [...shown, `and ${String(more)} more`]
	return new Error(`${messageOf(error)}\nWhat the build's network refused:\n${lines.join('\n')}`, { cause: error })
}

/**
 * What a build's network rules decide, as the text a built image is recorded with: the hosts they
 * allow and deny, sorted and once each, so the same rules in another order or split another way
 * reuse the image, and any change to what they let through builds it again.
 */
function networkKey(rules: readonly BuildNetworkRule[]): string {
	const hostsOf = (kind: BuildNetworkRule['kind']) =>
		[...new Set(rules.filter((rule) => rule.kind === kind).flatMap((rule) => rule.hosts))].toSorted()
	return JSON.stringify({ allow: hostsOf('allow'), deny: hostsOf('deny') })
}
