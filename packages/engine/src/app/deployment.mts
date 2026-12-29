import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { replaceFile } from '@mesh-flow/gateway'
import { appImageFolder, AppManifest, appManifestFile, isDockerfileSandbox } from '@mesh-flow/protocol'
import { abortable, SandboxSpecification } from '@mesh-flow/sandbox'
import * as tar from 'tar'
import { z } from 'zod'
import type { ImageBuilding } from '../control/image-building.mts'
import { countedKeys } from '../counted-keys.mts'
import { EngineError } from '../engine/engine-error.mts'
import { hasErrorCode, messageOf } from '../errors.mts'
import { fanOut } from '../fan-out.mts'
import { copyTarball, copyTarballWithout } from './copy-tarball.mts'
import type { SandboxImages } from './sandbox-images.mts'
import { entryPath } from './tarball-entry.mts'

/**
 * One deployed version of the app: its tarball, what it declares, and the sandbox its runs get. The
 * app of a version never changes; the sandbox of a Dockerfile app does when its base image moved.
 */
export interface DeploymentVersion {
	/** The first characters of the SHA-256 of the tarball deployed: the same build deploys as the same version. */
	readonly version: string
	readonly manifest: AppManifest
	/** The built app, packed, without what its sandbox image is built from: what a run's sandbox gets. */
	readonly tarball: string
	/** The sandbox a run of this version gets: its image as the app names it, or as the engine built it. */
	readonly sandbox: SandboxSpecification
}

/** What a deploy takes besides the tarball. */
export interface DeployOptions {
	/** Build a Dockerfile app's sandbox image even when one from the same source is there. */
	readonly rebuild?: boolean
}

/** What {@link openDeployment} works with besides its folder. */
export interface OpenDeploymentOptions {
	/** Where what goes wrong in the background is reported. Default: nowhere. */
	readonly log?: (message: string) => void
	/** How a version's sandbox is made ready. Default: only images on a registry, none built. */
	readonly images?: SandboxImages
}

/**
 * The app deployed in the engine's home: its current version, kept on disk so it's there after a
 * restart. Older versions are removed once no run copies them.
 */
export interface Deployment {
	/**
	 * Makes the built app packed in `tarball` the current version, once its sandbox image is ready:
	 * built first for a Dockerfile app, unless one from the same source is there.
	 */
	readonly deploy: (tarball: string, abortSignal: AbortSignal, options?: DeployOptions) => Promise<DeploymentVersion>
	/** The sandbox image being built for a deploy, if one is: runs don't start or continue meanwhile. */
	readonly building: () => ImageBuilding | undefined
	/** Calls `listener` each time an image build starts or ends, until `abortSignal` aborts. */
	readonly onBuildingChange: (listener: () => void, abortSignal: AbortSignal) => void
	/** The current version, if the app was ever deployed. */
	readonly current: () => DeploymentVersion | undefined
	/**
	 * Calls `use` with the current version, and keeps that version on disk until what `use` returns
	 * settles, even if a deploy makes another version current in the meantime. Use it to copy the
	 * version's tarball, such as when a run starts. It waits for nothing but `use`, which takes its
	 * own abort signal.
	 */
	readonly withCurrent: <Result>(use: (current: DeploymentVersion | undefined) => Promise<Result>) => Promise<Result>
	/**
	 * Removes the built sandbox images that neither the current version, a version a `withCurrent`
	 * holds, nor one of `runImages` uses, asking `runImages` again before each image. It waits for a
	 * deploy under way, so the image a deploy is about to make current is never taken. A call while
	 * one is queued and not begun joins it, and that pass asks the first caller's `runImages`. Never
	 * rejects.
	 */
	readonly removeUnusedImages: (runImages: () => ReadonlySet<string>) => Promise<void>
	/**
	 * Calls `use` once the image removal under way, if one is, is done, without waiting for anything
	 * else such as a deploy. A removal that starts later asks what's in use before each image, so an
	 * image `use` finds stays for whatever the caller kept in use before calling this. `use` gets
	 * `abortSignal`, which also aborts once the deployment closes.
	 */
	readonly afterImageRemoval: <Result>(use: (abortSignal: AbortSignal) => Promise<Result>, abortSignal: AbortSignal) => Promise<Result>
	/**
	 * Calls `listener` after each deploy, also one that failed, which may have imported an image no
	 * version uses, until `abortSignal` aborts.
	 */
	readonly onDeployEnded: (listener: () => void, abortSignal: AbortSignal) => void
	/** Waits for the writes under way and refuses new ones, so the engine's home can be let go. */
	readonly close: () => Promise<void>
}

/** What the engine answers when a trigger or a settings check comes before the first deploy. */
export const noAppMessage = 'There is no app: deploy it first.'

/** How many hex characters of the tarball's hash name a version. */
export const versionLength = 12

/** What a version's name looks like: the start of a SHA-256 in hex. */
const versionPattern = new RegExp(`^[0-9a-f]{${String(versionLength)}}$`)

/** The built app's tarball, in a version's folder. */
export const tarballFile = 'app.tgz'

/** The sandbox a version's runs get, in its folder: a {@link SandboxSpecification}. */
export const sandboxFile = 'sandbox.json'

/** The file in the deployment's root that names the current version. */
export const currentFile = 'current'

/** How many times a removal tries again when a folder is briefly in use, such as by a virus scanner on Windows. */
const removeMaxRetries = 3

/**
 * The app in `root`: a folder for the current version, and a `current` file that names it. Loads
 * what's there, as long as `openAbortSignal` allows; a current version that can't be read is reported to
 * `log` and left out, so the engine still starts and a deploy fixes it. Writes go one after another.
 *
 * A deploy writes the new version's folder whole before `current` names it, then removes the other
 * folders that no `withCurrent` holds; a folder held is removed once it's let go, or at the next
 * open when it's let go after `close`. A folder that can't be removed is reported to `log` and tried
 * again at the next deploy, release or open. Only one process may use `root` at a time, since each
 * removes the versions it doesn't know.
 */
export async function openDeployment(root: string, openAbortSignal: AbortSignal, options: OpenDeploymentOptions = {}): Promise<Deployment> {
	const log = options.log ?? (() => undefined)
	const images = options.images ?? registryImagesOnly
	await mkdir(root, { recursive: true })
	openAbortSignal.throwIfAborted()
	let current = await loadCurrent(root).catch((error: unknown) => {
		log(`Left out the app: ${messageOf(error)} Deploy it again.`)
		return undefined
	})
	/** The versions `withCurrent` calls hold, each as many times as calls hold it. */
	const heldVersions = countedKeys()
	/**
	 * The sandbox images `withCurrent` calls hold, each as many times as calls hold it: a rebuild deploys the same
	 * version with another image, and a call that held the version before keeps the image it had.
	 */
	const heldImages = countedKeys()
	/** Tells the listeners of `onDeployEnded` that a deploy ended. */
	const deploysEnded = fanOut<undefined>()
	let writing: Promise<unknown> = Promise.resolve()
	let closed = false
	/** Stops an image removal under way, which waits for nothing else to finish, and a look for an image after one. */
	const closeAbortController = new AbortController()
	/** The image removal under way, if one is. */
	let removal: Promise<void> | undefined
	/** An image removal queued that hasn't begun, which a later ask joins: it asks what's in use as it goes. */
	let waitingRemoval: Promise<void> | undefined
	const queued = <Result,>(write: () => Promise<Result>): Promise<Result> => {
		if (closed) return Promise.reject(new EngineError('conflict', 'The engine is shutting down.'))
		const next = writing.then(write)
		writing = next.catch(() => undefined)
		return next
	}
	/**
	 * Removes the folder of `version`. Never throws: a failure is reported to `log`, and the next
	 * removal tries it again.
	 */
	const removeVersion = async (version: string) => {
		await rm(path.join(root, version), { recursive: true, force: true, maxRetries: removeMaxRetries }).catch((removalError: unknown) => {
			log(`Removing version ${version} in ${root} failed, so it's tried again later: ${messageOf(removalError)}`)
		})
	}
	/**
	 * Removes the version folders that aren't current and that nothing holds, one by one, and stops
	 * once the deployment closes or `abortSignal` aborts. Without `abortSignal`, only closing stops it:
	 * after a deploy or a release it's cleanup, which the caller's abort mustn't skip. Never throws: a
	 * folder it can't remove is reported to `log`, and the next removal tries it again.
	 */
	const removeOldVersions = async (abortSignal?: AbortSignal) => {
		const entries = await readdir(root, { withFileTypes: true }).catch((error: unknown) => {
			log(`Listing the versions in ${root} failed, so older ones are removed later: ${messageOf(error)}`)
			return []
		})
		for (const entry of entries) {
			if (closed || abortSignal?.aborted === true) return
			if (!entry.isDirectory() || entry.name === current?.version || heldVersions.has(entry.name)) continue
			await removeVersion(entry.name)
		}
	}
	// Removed when a crash or a failed removal left them, before anything can hold one.
	if (current !== undefined) await removeOldVersions(openAbortSignal)
	openAbortSignal.throwIfAborted()
	return Object.freeze({
		deploy: (tarball, abortSignal, deployOptions) =>
			queued(async () => {
				abortSignal.throwIfAborted()
				const version = (await sha256Of(tarball, abortSignal)).slice(0, versionLength)
				const folder = path.join(root, version)
				const manifest = await manifestIn(tarball)
				abortSignal.throwIfAborted()
				// Before anything is written: a build that fails leaves the current version as it is.
				const sandbox = await images.prepare(tarball, manifest, { rebuild: deployOptions?.rebuild === true }, abortSignal)
				// Runs may be copying it right now: a redeploy of the same build leaves it be.
				if (!(await versionIsComplete(folder))) {
					try {
						await mkdir(folder, { recursive: true })
						// Every run copies it, and what its image was built from is in the image already.
						const kept = path.join(folder, tarballFile)
						if (manifest.imageSource === undefined) await copyTarball(tarball, kept, abortSignal)
						else await copyTarballWithout(appImageFolder, tarball, kept, abortSignal)
						await writeSandbox(folder, sandbox, abortSignal)
						// Written last: it marks the version complete.
						await replaceFile(path.join(folder, appManifestFile), JSON.stringify(manifest, null, '\t'), { abortSignal })
					} catch (error) {
						// A folder that isn't complete is neither current nor held, so no run needs what's in it.
						await removeVersion(version)
						throw error
					}
				} else {
					// The same build, with its image built again: runs started before keep the image they have.
					await writeSandbox(folder, sandbox, abortSignal)
					// Taken as current before anything else is awaited, so a deploy aborted after this write leaves
					// the engine on the image the version's folder now names, and image removal keeps it.
					if (version === current?.version) current = { ...current, sandbox }
				}
				abortSignal.throwIfAborted()
				await replaceFile(path.join(root, currentFile), version, { abortSignal })
				const deployed: DeploymentVersion = { version, manifest, tarball: path.join(folder, tarballFile), sandbox }
				current = deployed
				await removeOldVersions()
				return deployed
			}).finally(() => {
				deploysEnded.announce(undefined)
			}),
		current: () => current,
		building: images.building,
		onBuildingChange: images.onBuildingChange,
		withCurrent: async (use) => {
			// Taken before anything is awaited, so a deploy that lands meanwhile leaves this version be.
			const held = current
			if (held === undefined) return use(undefined)
			const heldImage = held.sandbox.image
			const releaseVersion = heldVersions.hold(held.version)
			const releaseImage = heldImages.hold(heldImage)
			try {
				return await use(held)
			} finally {
				releaseImage()
				if (releaseVersion()) {
					// Only a `log` that throws can fail it, and that mustn't fail what `use` returned.
					if (held.version !== current?.version && !closed) void queued(removeOldVersions).catch(() => undefined)
				}
			}
		},
		removeUnusedImages: async (runImages) => {
			if (waitingRemoval !== undefined) return waitingRemoval
			const isInUse = (image: string) => image === current?.sandbox.image || heldImages.has(image) || runImages().has(image)
			waitingRemoval = queued(async () => {
				waitingRemoval = undefined
				const removing = images.removeUnused(isInUse, closeAbortController.signal)
				removal = removing
				try {
					await removing
				} finally {
					if (removal === removing) removal = undefined
				}
			}).catch(() => undefined)
			return waitingRemoval
		},
		afterImageRemoval: async (use, abortSignal) => {
			if (closed) throw new EngineError('conflict', 'The engine is shutting down.')
			const lookAbortSignal = AbortSignal.any([abortSignal, closeAbortController.signal])
			await abortable(removal ?? Promise.resolve(), lookAbortSignal)
			return use(lookAbortSignal)
		},
		onDeployEnded: (listener, abortSignal) => {
			deploysEnded.onChange(listener, abortSignal)
		},
		close: async () => {
			closed = true
			closeAbortController.abort()
			await writing
		},
	} satisfies Deployment)
}

/** Whether a version's folder holds its tarball and its manifest, which is written last. */
async function versionIsComplete(folder: string): Promise<boolean> {
	return (await Promise.all([pathExists(path.join(folder, tarballFile)), pathExists(path.join(folder, appManifestFile))])).every(Boolean)
}

async function pathExists(file: string): Promise<boolean> {
	try {
		await stat(file)
		return true
	} catch (error) {
		if (hasErrorCode(error, 'ENOENT')) return false
		throw error
	}
}

/**
 * The version `current` names, or nothing before the first deploy, when there is no `current`. A
 * `current` that names no complete version, such as one whose folder was removed by hand, throws.
 */
async function loadCurrent(root: string): Promise<DeploymentVersion | undefined> {
	const named = await readFile(path.join(root, currentFile), 'utf8').catch((error: unknown) => {
		if (hasErrorCode(error, 'ENOENT')) return undefined
		throw error
	})
	if (named === undefined) return undefined
	try {
		const version = named.trim()
		if (!versionPattern.test(version)) throw new Error(`${JSON.stringify(version)} isn't a version.`)
		const folder = path.join(root, version)
		const manifest = AppManifest.parse(JSON.parse(await readFile(path.join(folder, appManifestFile), 'utf8')))
		const sandbox = SandboxSpecification.parse(JSON.parse(await readFile(path.join(folder, sandboxFile), 'utf8')))
		return { version, manifest, tarball: path.join(folder, tarballFile), sandbox }
	} catch (error) {
		throw new Error(`Its current version in ${root} can't be read: ${messageOf(error)}`, { cause: error })
	}
}

/** The manifest packed in a built app's tarball, checked against what the engine's sandboxes take. */
async function manifestIn(tarball: string): Promise<AppManifest> {
	let text: string | undefined
	await listTarball({
		file: tarball,
		filter: (entry) => entryPath(entry) === appManifestFile,
		onReadEntry: (entry) => {
			const chunks: Buffer[] = []
			entry.on('data', (chunk: Buffer) => chunks.push(chunk))
			entry.on('end', () => {
				text = Buffer.concat(chunks).toString('utf8')
			})
		},
	})
	if (text === undefined) throw new EngineError('invalid', `The app has no ${appManifestFile}: deploy what mesh-flow build wrote.`)
	const parsed = AppManifest.safeParse(parseJsonOrUndefined(text))
	if (!parsed.success) throw new EngineError('invalid', `The app's ${appManifestFile} isn't valid:\n${z.prettifyError(parsed.error)}`)
	const { sandbox } = parsed.data.description
	if (!isDockerfileSandbox(sandbox)) {
		const checked = SandboxSpecification.safeParse(sandbox)
		if (!checked.success)
			throw new EngineError('invalid', `The app's sandbox isn't one the engine can make:\n${z.prettifyError(checked.error)}`)
	}
	return parsed.data
}

/** Sandboxes of apps that name an image on a registry; a Dockerfile app is refused, with no backend to build it for. */
const registryImagesOnly: SandboxImages = {
	prepare: async (_tarball, manifest) => {
		const { sandbox } = manifest.description
		if (isDockerfileSandbox(sandbox)) throw new EngineError('unavailable', 'This deployment builds no sandbox images.')
		return SandboxSpecification.parse(sandbox)
	},
	building: () => undefined,
	onBuildingChange: () => undefined,
	removeUnused: () => Promise.resolve(),
}

/** The value `text` holds as JSON, or nothing when it isn't JSON. */
function parseJsonOrUndefined(text: string): unknown {
	try {
		return JSON.parse(text)
	} catch {
		return undefined
	}
}

/** The SHA-256 of a tarball, in hex. A tarball that isn't there is the caller's mistake. */
async function sha256Of(file: string, abortSignal: AbortSignal): Promise<string> {
	const hash = createHash('sha256')
	try {
		await pipeline(createReadStream(file), hash, { signal: abortSignal })
	} catch (error) {
		if (hasErrorCode(error, 'ENOENT')) throw new EngineError('invalid', `There is no tarball at ${file}.`)
		throw error
	}
	return hash.digest('hex')
}

/** `tar.list`, with a file that can't be read as a tarball, corrupt or not one at all, as the caller's mistake. */
async function listTarball(options: tar.TarOptionsWithAliasesAsyncFile): Promise<void> {
	try {
		await tar.list(options)
	} catch (error) {
		throw new EngineError('invalid', `${options.file} can't be read as a tarball (${messageOf(error)}): deploy what mesh-flow build wrote.`)
	}
}

/** Writes the sandbox a version's runs get into its folder. */
async function writeSandbox(folder: string, sandbox: SandboxSpecification, abortSignal: AbortSignal): Promise<void> {
	await replaceFile(path.join(folder, sandboxFile), JSON.stringify(sandbox, null, '\t'), { abortSignal })
}
