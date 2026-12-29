import { chmod, copyFile, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { appImageContext, appImageDockerfile, type AppImageSource, type DockerfileSandboxDescription } from '@mesh-flow/protocol'
import { contextFiles, imageSourceHash, readDockerfile, type ContextFile } from '@mesh-flow/sandbox-image'
import { hasErrorCode } from '../has-error-code.mts'

/** What {@link packImageSource} did: packed the source, or found what's wrong with it. */
export type PackedImageSource =
	| { readonly success: true; readonly imageSource: AppImageSource }
	| { readonly success: false; readonly problems: readonly string[] }

/**
 * Checks the app's Dockerfile and packs it into the built app in `out`, with the files of its build
 * context that its `COPY` steps take, so the engine can build the image from the app alone. Both
 * paths of `sandbox` are in the app's folder `root`.
 */
export async function packImageSource(
	root: string,
	sandbox: DockerfileSandboxDescription,
	out: string,
	abortSignal: AbortSignal,
): Promise<PackedImageSource> {
	abortSignal.throwIfAborted()
	const { path: dockerfilePath, context } = sandbox.dockerfile
	const [dockerfileInApp, contextInApp] = await Promise.all([insideApp(root, dockerfilePath), insideApp(root, context)])
	if ('problem' in dockerfileInApp || 'problem' in contextInApp) {
		return { success: false, problems: [dockerfileInApp, contextInApp].flatMap((inApp) => ('problem' in inApp ? [inApp.problem] : [])) }
	}
	const dockerfileAbsolute = dockerfileInApp.absolute
	const contextAbsolute = contextInApp.absolute
	const [dockerfileStatus, contextStatus] = await Promise.all([stat(dockerfileAbsolute), stat(contextAbsolute)])
	if (!dockerfileStatus.isFile()) return { success: false, problems: [`${dockerfilePath} in the app's folder isn't a file.`] }
	if (!contextStatus.isDirectory()) return { success: false, problems: [`${context} in the app's folder isn't a folder.`] }
	// A small file, read whole; checked after, so an abort rejects with its own reason.
	const dockerfileText = await readFile(dockerfileAbsolute, 'utf8')
	abortSignal.throwIfAborted()
	const dockerfileReading = readDockerfile(dockerfileText)
	if (!dockerfileReading.success)
		return { success: false, problems: dockerfileReading.problems.map((problem) => `${dockerfilePath}, ${problem}`) }
	const contextReading = await contextFiles(contextAbsolute, dockerfileReading.dockerfile, abortSignal)
	if (!contextReading.success) {
		const file = contextReading.file === 'Dockerfile' ? dockerfilePath : path.posix.join(context, contextReading.file)
		return { success: false, problems: contextReading.problems.map((problem) => `${file}, ${problem}`) }
	}
	const files = await outsideBuiltApp(contextReading.files, out)
	const contextFolder = path.join(out, appImageContext)
	await mkdir(contextFolder, { recursive: true })
	// The text that was checked, not the file again: a save during the build can't slip past the check.
	await writeFile(path.join(out, appImageDockerfile), dockerfileText)
	const packed: ContextFile[] = []
	for (const file of files) {
		abortSignal.throwIfAborted()
		const target = path.join(contextFolder, file.relative)
		await mkdir(path.dirname(target), { recursive: true })
		await copyFile(file.absolute, target)
		await chmod(target, file.mode)
		packed.push({ ...file, absolute: target })
	}
	// Hashed from the packed copies, so the hash always says what the engine builds from.
	return { success: true, imageSource: { hash: await imageSourceHash(dockerfileText, packed, abortSignal) } }
}

/**
 * The files that aren't in the built app's folder `out`: when the context holds it, as with
 * `COPY . /app` and the default `.mesh-flow/app`, the bundle would otherwise go in the image and
 * every change to a workflow would build the image again. Creates `out` first, so its real path
 * can be read.
 */
async function outsideBuiltApp(files: readonly ContextFile[], out: string): Promise<ContextFile[]> {
	await mkdir(out, { recursive: true })
	const realOut = await realpath(out)
	return files.filter((file) => !isIn(file.absolute, realOut))
}

/** Whether `absolute` is the folder `folder` or in it, at any depth. */
function isIn(absolute: string, folder: string): boolean {
	const fromFolder = path.relative(folder, absolute)
	return fromFolder !== '..' && !fromFolder.startsWith(`..${path.sep}`) && !path.isAbsolute(fromFolder)
}

type InsideApp = { readonly absolute: string } | { readonly problem: string }

/**
 * Where `relative` really is, after following symbolic links, as long as that is still in the app's
 * folder `root`: a link out of it would pack files from elsewhere on the machine.
 */
async function insideApp(root: string, relative: string): Promise<InsideApp> {
	const realRoot = await realpath(root)
	try {
		const absolute = await realpath(path.join(root, relative))
		if (isIn(absolute, realRoot)) return { absolute }
		return { problem: `${relative} leads out of the app's folder, through a symbolic link.` }
	} catch (error) {
		if (hasErrorCode(error, 'ENOENT') || hasErrorCode(error, 'ENOTDIR')) return { problem: `There is no ${relative} in the app's folder.` }
		throw error
	}
}
