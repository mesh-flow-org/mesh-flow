import { existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { appImageContext, appImageDockerfile, type AppImageSource, type DockerfileSandboxDescription } from '@mesh-flow/protocol'
import { contextFiles, imageSourceHash, readDockerfile } from '@mesh-flow/sandbox-image'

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
	const { path: dockerfilePath, context } = sandbox.dockerfile
	const dockerfileFile = path.join(root, dockerfilePath)
	if (!existsSync(dockerfileFile)) return { success: false, problems: [`There is no ${dockerfilePath} in the app's folder.`] }
	const dockerfileText = await readFile(dockerfileFile, { encoding: 'utf8', signal: abortSignal })
	const reading = readDockerfile(dockerfileText)
	if (!reading.success) return { success: false, problems: reading.problems.map((problem) => `${dockerfilePath}, ${problem}`) }
	const files = await contextFiles(path.join(root, context), reading.dockerfile, abortSignal)
	if (!files.success) return { success: false, problems: files.problems.map((problem) => `${dockerfilePath}, ${problem}`) }
	const contextFolder = path.join(out, appImageContext)
	await mkdir(contextFolder, { recursive: true })
	await copyFile(dockerfileFile, path.join(out, appImageDockerfile))
	for (const file of files.files) {
		abortSignal.throwIfAborted()
		const target = path.join(contextFolder, file.relative)
		await mkdir(path.dirname(target), { recursive: true })
		await copyFile(file.absolute, target)
		await chmod(target, file.mode)
	}
	return { success: true, imageSource: { hash: await imageSourceHash(dockerfileText, files.files, abortSignal) } }
}
