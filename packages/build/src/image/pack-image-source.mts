import { chmod, copyFile, mkdir, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { appImageContext, appImageDockerfile, type AppImageSource, type DockerfileSandboxDescription } from '@mesh-flow/protocol'
import { contextFiles, imageSourceHash, readDockerfile } from '@mesh-flow/sandbox-image'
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
	const status = await stat(dockerfileAbsolute)
	if (!status.isFile()) return { success: false, problems: [`${dockerfilePath} in the app's folder isn't a file.`] }
	const dockerfileText = await readFile(dockerfileAbsolute, { encoding: 'utf8', signal: abortSignal })
	const reading = readDockerfile(dockerfileText)
	if (!reading.success) return { success: false, problems: reading.problems.map((problem) => `${dockerfilePath}, ${problem}`) }
	const files = await contextFiles(contextAbsolute, reading.dockerfile, abortSignal)
	if (!files.success) return { success: false, problems: files.problems.map((problem) => `${dockerfilePath}, ${problem}`) }
	const contextFolder = path.join(out, appImageContext)
	await mkdir(contextFolder, { recursive: true })
	await copyFile(dockerfileAbsolute, path.join(out, appImageDockerfile))
	for (const file of files.files) {
		abortSignal.throwIfAborted()
		const target = path.join(contextFolder, file.relative)
		await mkdir(path.dirname(target), { recursive: true })
		await copyFile(file.absolute, target)
		await chmod(target, file.mode)
	}
	return { success: true, imageSource: { hash: await imageSourceHash(dockerfileText, files.files, abortSignal) } }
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
		const fromRoot = path.relative(realRoot, absolute)
		if (fromRoot !== '..' && !fromRoot.startsWith(`..${path.sep}`) && !path.isAbsolute(fromRoot)) return { absolute }
		return { problem: `${relative} leads out of the app's folder, through a symbolic link.` }
	} catch (error) {
		if (hasErrorCode(error, 'ENOENT') || hasErrorCode(error, 'ENOTDIR')) return { problem: `There is no ${relative} in the app's folder.` }
		throw error
	}
}
