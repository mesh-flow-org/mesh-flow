import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { contextFiles, copyPatternMatches, type ContextFile } from '../src/build-context.mts'
import { patternRule } from '../src/docker-pattern.mts'
import type { Dockerfile } from '../src/dockerfile.mts'
import { imageSourceHash } from '../src/image-source-hash.mts'

/** How soon an aborted read of the context has to settle. */
const promptly = duration.of('2s')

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
		expect(patterned).toMatchObject({ success: true, files: [{ relative: 'a.json' }, { relative: 'b.json' }] })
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
			file: 'Dockerfile',
			problems: [
				'line 2: COPY ../secrets leaves the build context.',
				"line 3: COPY missing.sh matches no file that .dockerignore doesn't leave out.",
				'line 4: COPY link.sh takes link.sh, a symbolic link: copy what it points at, or leave it out in .dockerignore.',
			],
		})
	})
})

describe('contextFiles as Docker reads a context', () => {
	test('refuses a file reached through a folder that is a symbolic link', async ({ abortSignal }) => {
		// Arrange
		const outside = await temporaryDirectory()
		await writeFiles(outside, { 'secret.txt': 'not for the image\n' })
		const directory = await temporaryDirectory()
		await symlink(outside, path.join(directory, 'linked'), 'dir')

		// Act
		const reading = await contextFiles(directory, copying('linked/secret.txt', 'linked/*.txt', '.'), abortSignal)

		// Assert
		expect(reading).toEqual({
			success: false,
			file: 'Dockerfile',
			problems: [
				'line 2: COPY linked/secret.txt takes linked, a symbolic link: copy what it points at, or leave it out in .dockerignore.',
				'line 3: COPY linked/*.txt takes linked, a symbolic link: copy what it points at, or leave it out in .dockerignore.',
				'line 4: COPY . takes linked, a symbolic link: copy what it points at, or leave it out in .dockerignore.',
			],
		})
	})

	test('takes back a file that a .dockerignore exception names in an ignored folder, also through a pattern', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		await writeFiles(directory, { '.dockerignore': 'docs\n!docs/README.md\n', 'docs/README.md': '# Docs\n', 'docs/notes.md': '' })

		// Act
		const everything = await contextFiles(directory, copying('.'), abortSignal)
		const patterned = await contextFiles(directory, copying('doc*'), abortSignal)

		// Assert
		expect(everything).toMatchObject({ success: true, files: [{ relative: '.dockerignore' }, { relative: 'docs/README.md' }] })
		expect(patterned).toMatchObject({ success: true, files: [{ relative: 'docs/README.md' }] })
	})

	test('reads a source with a slash at its end as the same path, and leaves out what .dockerignore does', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		await writeFiles(directory, { '.dockerignore': 'src/secret.env\n', 'src/index.ts': '', 'src/secret.env': '' })

		// Act
		const folder = await contextFiles(directory, copying('src/'), abortSignal)
		const root = await contextFiles(directory, copying('./'), abortSignal)

		// Assert
		expect(folder.success && folder.files.map((file) => file.relative)).toEqual(['src/index.ts'])
		expect(root.success && root.files.map((file) => file.relative)).toEqual(['.dockerignore', 'src/index.ts'])
	})

	test('matches names that start with a dot, and orders files the same on every machine', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		await writeFiles(directory, { '.npmrc': '', 'z.txt': '', 'å.txt': '', 'aa.txt': '', 'B.txt': '' })

		// Act
		const reading = await contextFiles(directory, copying('*'), abortSignal)

		// Assert
		expect(reading.success && reading.files.map((file) => file.relative)).toEqual(['.npmrc', 'B.txt', 'aa.txt', 'z.txt', 'å.txt'])
	})

	test('takes parentheses and braces in a pattern as themselves, and refuses a class that is not closed', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		await writeFiles(directory, { 'app/(group)/page.tsx': '', 'app/{z}/page.tsx': '' })

		// Act
		const reading = await contextFiles(directory, copying('app/(group)/*.tsx', 'app/{z}*'), abortSignal)
		const open = await contextFiles(directory, copying('app/[a'), abortSignal)

		// Assert
		expect(reading).toMatchObject({ success: true, files: [{ relative: 'app/(group)/page.tsx' }, { relative: 'app/{z}/page.tsx' }] })
		expect(open).toEqual({
			success: false,
			file: 'Dockerfile',
			problems: [`line 2: COPY app/[a isn't a pattern: ${patternRule}.`],
		})
	})

	test('fails on a .dockerignore it cannot read, rather than leaving nothing out', async ({ abortSignal }) => {
		// Arrange
		const directory = await temporaryDirectory()
		await mkdir(path.join(directory, '.dockerignore'))

		// Act
		const reading = contextFiles(directory, copying('.'), abortSignal)

		// Assert
		await expect(reading).rejects.toThrow('EISDIR')
	})

	test('stops when its abort signal aborts while it reads the context', async () => {
		// Arrange
		const directory = await temporaryDirectory()
		await writeFiles(directory, { '.dockerignore': '', 'a/b/c.txt': '' })
		const controller = new AbortController()

		// Act
		const reading = contextFiles(directory, copying('.'), controller.signal)
		controller.abort(new Error('Shutting down.'))

		// Assert
		await expect(settlesWithin(reading, promptly)).rejects.toThrow('Shutting down.')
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
async function filesOf(directory: string, abortSignal: AbortSignal): Promise<readonly ContextFile[]> {
	const reading = await contextFiles(directory, copying('setup.sh'), abortSignal)
	if (!reading.success) throw new Error(reading.problems.join('\n'))
	return reading.files
}

describe('copyPatternMatches', () => {
	test('gives what a pattern matches, dotfiles too, but not what is in a matched folder, nor the folder it starts in', async ({
		abortSignal,
	}) => {
		// Arrange
		const directory = await temporaryDirectory()
		await writeFiles(directory, {
			'.dockerignore': 'config/*.log\n',
			'config/.npmrc': 'registry\n',
			'config/settings.json': '{}\n',
			'config/old.log': 'old output\n',
			'config/nested/deep.json': '{}\n',
		})

		// Act
		const matches = await copyPatternMatches(directory, 'config/**', abortSignal)

		// Assert
		expect(matches).toEqual(['config/.npmrc', 'config/nested', 'config/settings.json'])
	})
})
