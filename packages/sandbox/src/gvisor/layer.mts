import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, lstat, mkdir, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { ownerAccess, removeFolder } from './remove-folder.mts'

const execFileAsync = promisify(execFile)
const whiteoutPrefix = '.wh.'
const opaqueWhiteout = '.wh..wh..opq'

/** The bits of a file's mode that say who may do what with it, without its type. */
const permissionBits = 0o7777

/** A folder of the layer that its owner lacks access to, and the mode it has in the image. */
interface FolderMode {
	readonly relative: string
	readonly mode: number
}

/**
 * Unpacks one image layer onto the root filesystem of the layers below it, the way overlayfs
 * stacks them: whiteouts delete from below, and a directory replaces anything below that isn't
 * one, a symlink included. So nothing is ever written through a symlink from an earlier layer,
 * which could point anywhere on the host.
 *
 * GNU tar unpacks the layer itself, and refuses entries that go through a symlink in the same
 * layer. It detects gzip and zstd on its own.
 */
export async function applyLayer(archive: string, rootfs: string, abortSignal: AbortSignal): Promise<void> {
	const layer = `${rootfs}.layer`
	await removeFolder(layer)
	await mkdir(layer)
	try {
		// --numeric-owner keeps the image's uids on any host. Without warnings, which come one for each
		// file, as for a time in the future, and add up to more than the output that is kept.
		await execFileAsync('tar', ['-xf', archive, '-C', layer, '--numeric-owner', '--same-permissions', '--warning=none'], {
			signal: abortSignal,
		})
		const closedFolders = await prepareMerge(layer, rootfs)
		// Linked rather than copied, as only root reads a file that its owner may not. With
		// --remove-destination a symlink below is replaced, never written through.
		await execFileAsync('cp', ['-al', '--remove-destination', `${layer}/.`, rootfs], { signal: abortSignal })
		// Deepest first, as a folder can only be changed in one that is still accessible.
		for (const { relative, mode } of closedFolders.toReversed()) await chmod(path.join(rootfs, relative), mode)
	} finally {
		await removeFolder(layer)
	}
}

/**
 * Applies whiteouts and clears what the layer replaces, so linking its files into place finishes the
 * merge. A user that isn't root can only do that in folders it has access to, so this gives it access.
 * Returns the layer's folders that didn't, with their modes, each before the folders in it, to set
 * back once the merge is done.
 */
async function prepareMerge(layer: string, rootfs: string, relative = ''): Promise<FolderMode[]> {
	const here = path.join(layer, relative)
	const below = path.join(rootfs, relative)
	const mode = await makeAccessible(here)
	if (existsSync(below)) await makeAccessible(below)
	const closedFolders = (mode & ownerAccess) === ownerAccess ? [] : [{ relative, mode }]
	const entries = await readdir(here, { withFileTypes: true })

	if (entries.some((entry) => entry.name === opaqueWhiteout)) {
		// An opaque directory: nothing from lower layers stays visible in it.
		await emptyDirectory(below)
		await rm(path.join(here, opaqueWhiteout))
	}
	for (const entry of entries) {
		if (entry.name === opaqueWhiteout) continue
		const inLayer = path.join(here, entry.name)
		const target = path.join(below, entry.name)
		if (entry.name.startsWith(whiteoutPrefix)) {
			await removeFolder(path.join(below, whiteoutTarget(entry.name)))
			await rm(inLayer)
			continue
		}
		const existing = await lstat(target).catch(() => undefined)
		if (entry.isDirectory()) {
			if (existing !== undefined && !existing.isDirectory()) await rm(target, { force: true })
			closedFolders.push(...(await prepareMerge(layer, rootfs, path.join(relative, entry.name))))
		} else if (existing?.isDirectory()) {
			await removeFolder(target)
		}
	}
	return closedFolders
}

/** Lets the engine's user list and change the folder `folder`, and gives the mode it had. */
async function makeAccessible(folder: string): Promise<number> {
	const mode = (await lstat(folder)).mode & permissionBits
	if ((mode & ownerAccess) !== ownerAccess) await chmod(folder, mode | ownerAccess)
	return mode
}

/** `.wh.name` deletes `name`. Refuses names that would reach the directory itself or above it. */
function whiteoutTarget(entry: string): string {
	const name = entry.slice(whiteoutPrefix.length)
	if (name === '' || name === '.' || name === '..') throw new Error(`The image layer has an invalid whiteout: ${entry}`)
	return name
}

async function emptyDirectory(directory: string): Promise<void> {
	const existing = await lstat(directory).catch(() => undefined)
	if (!existing?.isDirectory()) return
	for (const entry of await readdir(directory)) await removeFolder(path.join(directory, entry))
}
