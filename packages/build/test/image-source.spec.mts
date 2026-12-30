import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import {
	appImageContext,
	appImageDockerfile,
	appManifestFile,
	type DockerfileSandboxDescription,
	type WorkflowsDescription,
} from '@mesh-flow/protocol'
import { settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { buildApp } from '../src/build-app.mts'
import { packImageSource } from '../src/image/pack-image-source.mts'
import { appRepository, describingEntry } from './support/app-repository.mts'

const sandboxDescription: DockerfileSandboxDescription = {
	dockerfile: { path: 'sandbox/Dockerfile', context: 'sandbox' },
	cpus: 2,
	memoryMb: 2048,
	registries: [],
	network: [],
}

const description: WorkflowsDescription = {
	sandbox: sandboxDescription,
	workflows: [{ name: 'greet', parameters: { type: 'object' } }],
	triggers: [{ kind: 'user', id: 'greet', workflow: 'greet' }],
	tools: [],
	sites: [],
	providers: [],
	models: [],
	ui: {},
}

/** How soon an aborted pack has to settle. */
const promptly = duration.of('2s')

const greetingPackage = { files: { 'index.js': `export const punctuation = '!'\n` } }

const dockerfileText = 'FROM node:26-bookworm\nCOPY install.sh /opt/\nRUN sh /opt/install.sh\n'

/** An app whose sandbox is `sandbox/Dockerfile`, with `files` next to it. */
function dockerfileApp(files: Readonly<Record<string, string>>): Promise<string> {
	return appRepository({
		files: { 'main.mts': describingEntry(description), 'greeting.mts': `export const greeting: string = 'Hello'\n`, ...files },
		packages: { greeting: greetingPackage },
	})
}

describe('buildApp with a Dockerfile sandbox', () => {
	test('packs the Dockerfile and only the files it copies, and records their hash', async ({ abortSignal }) => {
		// Arrange
		const directory = await dockerfileApp({
			'sandbox/Dockerfile': dockerfileText,
			'sandbox/install.sh': 'apt-get install --yes git\n',
			'sandbox/notes.md': 'Not copied.\n',
		})
		const out = path.join(await temporaryDirectory(), 'app')

		// Act
		const manifest = await buildApp({ directory, out, abortSignal })

		// Assert
		expect(await readFile(path.join(out, appImageDockerfile), 'utf8')).toBe(dockerfileText)
		expect(await readFile(path.join(out, appImageContext, 'install.sh'), 'utf8')).toBe('apt-get install --yes git\n')
		expect(existsSync(path.join(out, appImageContext, 'notes.md'))).toBe(false)
		expect(manifest.imageSource?.hash).toMatch(/^[0-9a-f]{64}$/)
		expect(JSON.parse(await readFile(path.join(out, appManifestFile), 'utf8'))).toMatchObject({ imageSource: manifest.imageSource })
	})

	test('gives the same hash for the same source, whatever else changed', async ({ abortSignal }) => {
		// Arrange
		const files = { 'sandbox/Dockerfile': dockerfileText, 'sandbox/install.sh': 'apt-get install --yes git\n' }
		const first = await dockerfileApp(files)
		const second = await dockerfileApp({ ...files, 'sandbox/notes.md': 'Changed.\n' })

		// Act
		const [firstManifest, secondManifest] = await Promise.all([
			buildApp({ directory: first, out: path.join(await temporaryDirectory(), 'app'), abortSignal }),
			buildApp({ directory: second, out: path.join(await temporaryDirectory(), 'app'), abortSignal }),
		])

		// Assert
		expect(secondManifest.imageSource).toEqual(firstManifest.imageSource)
	})

	test("fails without a manifest when the Dockerfile isn't one every backend builds", async ({ abortSignal }) => {
		// Arrange
		const directory = await dockerfileApp({ 'sandbox/Dockerfile': 'FROM node:26 AS build\nCOPY --from=build /app /app\n' })
		const out = path.join(await temporaryDirectory(), 'app')

		// Act
		const building = buildApp({ directory, out, abortSignal })

		// Assert
		await expect(building).rejects.toThrow(
			[
				"The app's Dockerfile can't be built:",
				"sandbox/Dockerfile, line 1: FROM takes only an image: stage names (AS) are for multi-stage builds, which aren't supported.",
				"sandbox/Dockerfile, line 2: COPY takes no --from: it copies from another stage, and multi-stage builds aren't supported.",
			].join('\n'),
		)
		expect(existsSync(path.join(out, appManifestFile))).toBe(false)
	})

	test('fails when there is no Dockerfile', async ({ abortSignal }) => {
		// Arrange
		const directory = await dockerfileApp({})

		// Act
		const building = buildApp({ directory, out: path.join(await temporaryDirectory(), 'app'), abortSignal })

		// Assert
		await expect(building).rejects.toThrow("There is no sandbox/Dockerfile in the app's folder.")
	})

	// Windows has no executable bit.
	test.skipIf(process.platform === 'win32')('keeps the executable bit of what it packs', async ({ abortSignal }) => {
		// Arrange
		const directory = await dockerfileApp({ 'sandbox/Dockerfile': dockerfileText, 'sandbox/install.sh': '' })
		await chmod(path.join(directory, 'sandbox', 'install.sh'), 0o700)
		const out = path.join(await temporaryDirectory(), 'app')

		// Act
		await buildApp({ directory, out, abortSignal })

		// Assert
		expect((await stat(path.join(out, appImageContext, 'install.sh'))).mode & 0o777).toBe(0o755)
	})
})

describe('packImageSource', () => {
	test("refuses a context or a Dockerfile that a symbolic link takes out of the app's folder", async ({ abortSignal }) => {
		// Arrange
		const outside = await temporaryDirectory()
		await writeFile(path.join(outside, 'Dockerfile'), dockerfileText)
		const root = await temporaryDirectory()
		await symlink(outside, path.join(root, 'sandbox'), 'dir')

		// Act
		const packed = await packImageSource(root, sandboxDescription, await temporaryDirectory(), abortSignal)

		// Assert
		expect(packed).toEqual({
			success: false,
			problems: [
				"sandbox/Dockerfile leads out of the app's folder, through a symbolic link.",
				"sandbox leads out of the app's folder, through a symbolic link.",
			],
		})
	})

	test('leaves the built app out of a context that holds it', async ({ abortSignal }) => {
		// Arrange
		const root = await temporaryDirectory()
		await writeFile(path.join(root, 'Dockerfile'), 'FROM node:26-bookworm\nCOPY . /opt/app/\n')
		await writeFile(path.join(root, 'install.sh'), '')
		const out = path.join(root, '.mesh-flow', 'app')
		await mkdir(out, { recursive: true })
		await writeFile(path.join(out, 'main.mjs'), 'export {}\n')
		const atRoot: DockerfileSandboxDescription = { ...sandboxDescription, dockerfile: { path: 'Dockerfile', context: '.' } }

		// Act
		const packed = await packImageSource(root, atRoot, out, abortSignal)

		// Assert
		expect(packed.success).toBe(true)
		expect(existsSync(path.join(out, appImageContext, 'install.sh'))).toBe(true)
		expect(existsSync(path.join(out, appImageContext, '.mesh-flow'))).toBe(false)
	})

	test("refuses a context that isn't a folder", async ({ abortSignal }) => {
		// Arrange
		const root = await temporaryDirectory()
		await mkdir(path.join(root, 'sandbox'))
		await writeFile(path.join(root, 'sandbox', 'Dockerfile'), dockerfileText)
		const fileContext: DockerfileSandboxDescription = {
			...sandboxDescription,
			dockerfile: { path: 'sandbox/Dockerfile', context: 'sandbox/Dockerfile' },
		}

		// Act
		const packed = await packImageSource(root, fileContext, await temporaryDirectory(), abortSignal)

		// Assert
		expect(packed).toEqual({ success: false, problems: ["sandbox/Dockerfile in the app's folder isn't a folder."] })
	})

	test('names the .dockerignore for a rule that is no pattern', async ({ abortSignal }) => {
		// Arrange
		const root = await temporaryDirectory()
		await mkdir(path.join(root, 'sandbox'))
		await writeFile(path.join(root, 'sandbox', 'Dockerfile'), dockerfileText)
		await writeFile(path.join(root, 'sandbox', '.dockerignore'), '[a\n')

		// Act
		const packed = await packImageSource(root, sandboxDescription, await temporaryDirectory(), abortSignal)

		// Assert
		expect(packed).toEqual({
			success: false,
			problems: [expect.stringMatching(/^sandbox\/\.dockerignore, line 1: \[a isn't a pattern/)],
		})
	})

	test('stops when its abort signal aborts while it packs', async () => {
		// Arrange
		const root = await temporaryDirectory()
		await mkdir(path.join(root, 'sandbox'))
		await writeFile(path.join(root, 'sandbox', 'Dockerfile'), dockerfileText)
		await writeFile(path.join(root, 'sandbox', 'install.sh'), '')
		const out = await temporaryDirectory()
		const controller = new AbortController()

		// Act
		const packing = packImageSource(root, sandboxDescription, out, controller.signal)
		controller.abort(new Error('Shutting down.'))

		// Assert
		await expect(settlesWithin(packing, promptly)).rejects.toThrow('Shutting down.')
	})
})
