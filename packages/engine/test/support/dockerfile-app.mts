import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { appImageDockerfile, appManifestFile, AppManifest } from '@mesh-flow/protocol'
import { digestPrefix } from '@mesh-flow/sandbox-image'
import { vi } from 'vitest'
import type { BuildImage } from '../../src/app/sandbox-images.mts'
import { builtApp } from './test-app.mts'

/** A digest for a base image's tag, as its registry would answer it. */
export const pinnedDigest = `${digestPrefix}${'1'.repeat(64)}`

/** The hash of the image source a first deploy builds from. */
export const firstSourceHash = 'a'.repeat(64)

/** The hash of another image source, as after a change to the Dockerfile or its files. */
export const secondSourceHash = 'b'.repeat(64)

/**
 * A test app with `workflows` whose sandbox is built from a Dockerfile, as `mesh-flow build` packs
 * one, with `hash` as the hash of what the image is built from, and `dockerfile` as its text.
 */
export async function dockerfileApp(
	workflows: Record<string, string>,
	hash = firstSourceHash,
	dockerfile = 'FROM node:26-slim\nRUN echo ready\n',
): Promise<string> {
	const folder = await builtApp(workflows)
	const manifestFile = path.join(folder, appManifestFile)
	const manifest = AppManifest.parse(JSON.parse(await readFile(manifestFile, 'utf8')))
	const description = {
		...manifest.description,
		sandbox: { dockerfile: { path: 'Dockerfile', context: '.' }, cpus: 1, memoryMb: 512, registries: [], network: [] },
	}
	await writeFile(manifestFile, JSON.stringify({ ...manifest, description, imageSource: { hash } }))
	await mkdir(path.join(folder, path.dirname(appImageDockerfile)), { recursive: true })
	await writeFile(path.join(folder, appImageDockerfile), dockerfile)
	return folder
}

/** The manifest of the app in `folder`. */
export async function manifestOf(folder: string): Promise<AppManifest> {
	return AppManifest.parse(JSON.parse(await readFile(path.join(folder, appManifestFile), 'utf8')))
}

/** A build that writes an empty archive, which the host backend takes as it is, and counts its calls. */
export function countingBuild() {
	const build = vi.fn<BuildImage>(async ({ archive }) => {
		await writeFile(archive, '')
	})
	return { build }
}
