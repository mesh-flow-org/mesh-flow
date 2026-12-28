import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { contextFiles } from '../src/build-context.mts'
import type { Dockerfile } from '../src/dockerfile.mts'
import { imageSourceHash } from '../src/image-source-hash.mts'

/** Writes `files`, by their path in `directory`, and makes their folders. */
async function writeFiles(directory: string, files: Readonly<Record<string, string>>): Promise<void> {
	for (const [relative, content] of Object.entries(files)) {
		await mkdir(path.dirname(path.join(directory, relative)), { recursive: true })
		await writeFile(path.join(directory, relative), content)
	}
}

/** A Dockerfile that copies `sources`, one COPY each. */
function copying(...sources: string[]): Dockerfile {
	return {
		base: 'node:26-slim',
		steps: sources.map((source, index) => ({ kind: 'copy', sources: [source], destination: '/opt/', line: index + 2 })),
	}
}

describe('contextFiles', () => {
	test('lists only what the COPY steps take, without what .dockerignore leaves out, with modes as git keeps them', async ({
		abortSignal,
	}) => {
		// Arrange
		const directory = await temporaryDirectory()
		await writeFiles(directory, {
			'.dockerignore': 'tools/*.log\n',
			'setup.sh': 'echo setup\n',
			'tools/install.sh': 'echo install\n',
			'tools/install.log': 'old output\n',
			'workflows/develop.mts': 'export {}\n',
		})
		await chmod(path.join(directory, 'setup.sh'), 0o700)

		// Act
		const reading = await contextFiles(directory, copying('/setup.sh', 'tools'), abortSignal)

		// Assert
		expect(reading).toEqual({
			success: true,
			files: [
				// Windows has no executable bit.
				{ relative: 'setup.sh', absolute: path.join(directory, 'setup.sh'), mode: process.platform === 'win32' ? 0o644 : 0o755 },
				{ relative: 'tools/install.sh', absolute: path.join(directory, 'tools', 'install.sh'), mode: 0o644 },
			],
		})
	})

	test('takes patterns, and nothing without a COPY', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		await writeFiles(directory, { 'a.json': '{}', 'b.json': '{}', 'c.txt': '' })

		// Act
		const patterned = await contextFiles(directory, copying('*.json'), abortSignal)
		const none = await contextFiles(directory, copying(), abortSignal)

		// Assert
		expect(patterned.success && patterned.files.map((file) => file.relative)).toEqual(['a.json', 'b.json'])
		expect(none).toEqual({ success: true, files: [] })
	})

	test('refuses sources outside the context, missing ones and symbolic links', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		await writeFiles(directory, { 'real.sh': '' })
		await symlink('real.sh', path.join(directory, 'link.sh'))

		// Act
		const reading = await contextFiles(directory, copying('../secrets', 'missing.sh', 'link.sh'), abortSignal)

		// Assert
		expect(reading).toEqual({
			success: false,
			problems: [
				'line 2: COPY ../secrets leaves the build context.',
				"line 3: COPY missing.sh matches no file that .dockerignore doesn't leave out.",
				'line 4: COPY link.sh takes link.sh, a symbolic link: copy what it points at.',
			],
		})
	})
})

describe('imageSourceHash', () => {
	test('changes with the Dockerfile and a file, and only then', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		await writeFiles(directory, { 'setup.sh': 'echo setup\n' })
		const first = await imageSourceHash('FROM node:26-slim\n', await filesOf(directory, abortSignal), abortSignal)

		// Act
		const again = await imageSourceHash('FROM node:26-slim\n', await filesOf(directory, abortSignal), abortSignal)
		const otherDockerfile = await imageSourceHash('FROM node:26-bookworm\n', await filesOf(directory, abortSignal), abortSignal)
		await writeFile(path.join(directory, 'setup.sh'), 'echo changed\n')
		const otherContent = await imageSourceHash('FROM node:26-slim\n', await filesOf(directory, abortSignal), abortSignal)

		// Assert
		expect(again).toBe(first)
		expect(new Set([first, otherDockerfile, otherContent]).size).toBe(3)
	})

	// Windows has no executable bit.
	test.skipIf(process.platform === 'win32')('changes when a file becomes executable', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		await writeFiles(directory, { 'setup.sh': 'echo setup\n' })
		const first = await imageSourceHash('FROM node:26-slim\n', await filesOf(directory, abortSignal), abortSignal)
		await chmod(path.join(directory, 'setup.sh'), 0o700)

		// Act
		const executable = await imageSourceHash('FROM node:26-slim\n', await filesOf(directory, abortSignal), abortSignal)

		// Assert
		expect(executable).not.toBe(first)
	})
})

/** The context files a Dockerfile that copies `setup.sh` takes. */
async function filesOf(directory: string, abortSignal: AbortSignal) {
	const reading = await contextFiles(directory, copying('setup.sh'), abortSignal)
	if (!reading.success) throw new Error(reading.problems.join('\n'))
	return reading.files
}
