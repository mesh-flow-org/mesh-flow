import { execFile } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { readDockerfile, type Dockerfile } from '@mesh-flow/sandbox-image'
import { duration } from '@mesh-flow/duration'
import { settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { z } from 'zod'
import { buildFromDockerfile, type BuildCommand, type BuildSandbox } from '../../src/image-build/build-from-dockerfile.mts'
import { expandVariables } from '../../src/image-build/expand-variables.mts'
import { blobFile } from '../support/oci-archives.mts'

const execFileAsync = promisify(execFile)
const promptly = duration.of('2s')

function dockerfileOf(text: string): Dockerfile {
	const reading = readDockerfile(text)
	if (!reading.success) throw new Error(reading.problems.join('\n'))
	return reading.dockerfile
}

/**
 * A build sandbox that records the commands it gets, answers `id` with `answers`, fails the commands
 * `fails` picks, and packs an empty root filesystem. Its base image runs as `baseUser`, or root.
 */
async function recordingSandbox(
	options: { answers?: Record<string, string>; fails?: (command: BuildCommand) => boolean; baseUser?: string } = {},
) {
	const outputFolder = await temporaryDirectory()
	const commands: BuildCommand[] = []
	const sandbox: BuildSandbox = {
		base: {
			environment: ['PATH=/usr/bin', 'BASE=yes'],
			workingDirectory: '/',
			...(options.baseUser === undefined ? {} : { user: options.baseUser }),
		},
		outputFolder,
		run: async (command) => {
			commands.push(command)
			if (options.fails?.(command) === true) throw new Error('it exited with 1:\nE: Unable to locate package nothing')
			if (command.command[0] === 'tar') {
				const empty = path.join(outputFolder, 'empty')
				await mkdir(empty, { recursive: true })
				await execFileAsync('tar', ['-cf', path.join(outputFolder, 'layer.tar'), '-C', empty, '.'])
			}
			return { output: options.answers?.[command.command.join(' ')] ?? '' }
		},
		beforePack: () => Promise.resolve(),
	}
	return { sandbox, commands }
}

const Index = z.object({ manifests: z.tuple([z.object({ digest: z.string() })]) })
const Manifest = z.object({ config: z.object({ digest: z.string() }) })

/** The image config in an OCI archive: its one manifest's config blob. */
async function configOf(archive: string, abortSignal: AbortSignal): Promise<unknown> {
	const folder = await temporaryDirectory()
	await execFileAsync('tar', ['-xf', archive, '-C', folder], { signal: abortSignal })
	const read = (file: string) => readFile(file, { encoding: 'utf8', signal: abortSignal })
	const index = Index.parse(JSON.parse(await read(path.join(folder, 'index.json'))))
	const manifest = Manifest.parse(JSON.parse(await read(blobFile(folder, index.manifests[0].digest))))
	return JSON.parse(await read(blobFile(folder, manifest.config.digest)))
}

describe('buildFromDockerfile', () => {
	test('runs each step with what the steps before it set, and packs the image with what they leave', async ({ abortSignal }) => {
		// Arrange
		const dockerfile = dockerfileOf(
			[
				'FROM node:26-slim',
				'ARG CHANNEL=stable',
				'ENV TOOL_HOME=/opt/tool PATH=/opt/tool/bin:$PATH',
				'WORKDIR $TOOL_HOME',
				'COPY setup.sh ./',
				'RUN ./setup.sh $CHANNEL',
				'USER app:staff',
				'RUN ["tool", "--version"]',
				'',
			].join('\n'),
		)
		const { sandbox, commands } = await recordingSandbox({
			answers: { 'id -u app': '1000\n', '/bin/sh -c grep "^$1:" /etc/group | cut -d: -f3 mesh-flow-build staff': '50\n' },
		})
		const archive = path.join(await temporaryDirectory(), 'image.tar')

		// Act
		await buildFromDockerfile({ dockerfile, sandbox, archive, log: () => undefined, abortSignal })

		// Assert
		const environment = { PATH: '/opt/tool/bin:/usr/bin', BASE: 'yes', TOOL_HOME: '/opt/tool', CHANNEL: 'stable' }
		expect(commands[0]).toMatchObject({ command: ['mkdir', '-p', '/opt/tool'], workingDirectory: '/', userId: 0, network: false })
		expect(commands[1]?.command.slice(4)).toEqual(['folder', '/opt/tool', 'setup.sh'])
		expect(commands[2]).toEqual({
			command: ['/bin/sh', '-c', './setup.sh $CHANNEL'],
			environment,
			workingDirectory: '/opt/tool',
			userId: 0,
			groupId: 0,
			network: true,
		})
		expect(commands[5]).toMatchObject({ command: ['tool', '--version'], userId: 1000, groupId: 50, network: true })
		expect(await configOf(archive, abortSignal)).toMatchObject({
			config: { Env: ['PATH=/opt/tool/bin:/usr/bin', 'BASE=yes', 'TOOL_HOME=/opt/tool'], WorkingDir: '/opt/tool', User: 'app:staff' },
		})
	})

	test("runs RUN steps as the base image's user, and WORKDIR and COPY as root", async ({ abortSignal }) => {
		// Arrange
		const dockerfile = dockerfileOf('FROM nginx-unprivileged:stable\nWORKDIR /site\nCOPY index.html ./\nRUN true\n')
		const { sandbox, commands } = await recordingSandbox({
			baseUser: '101',
			answers: { '/bin/sh -c id -g "$1" 2>/dev/null || echo 0 mesh-flow-build 101': '101\n' },
		})
		const archive = path.join(await temporaryDirectory(), 'image.tar')

		// Act
		await buildFromDockerfile({ dockerfile, sandbox, archive, log: () => undefined, abortSignal })

		// Assert
		const [, makeFolder, copy, run] = commands
		expect(makeFolder).toMatchObject({ command: ['mkdir', '-p', '/site'], userId: 0 })
		expect(copy?.command.slice(-2)).toEqual(['/site', 'index.html'])
		expect(copy).toMatchObject({ userId: 0, network: false })
		expect(run).toMatchObject({ command: ['/bin/sh', '-c', 'true'], userId: 101, groupId: 101, network: true })
		expect(await configOf(archive, abortSignal)).toMatchObject({ config: { User: '101' } })
	})

	test('says which line failed, with what its command wrote', async ({ abortSignal }) => {
		// Arrange
		const dockerfile = dockerfileOf('FROM node:26-slim\nRUN apt-get install -y nothing\n')
		const { sandbox } = await recordingSandbox({ fails: (command) => command.network })

		// Act
		const building = buildFromDockerfile({
			dockerfile,
			sandbox,
			archive: path.join(await temporaryDirectory(), 'image.tar'),
			log: () => undefined,
			abortSignal,
		})

		// Assert
		await expect(building).rejects.toThrow('Line 2 of the Dockerfile failed: it exited with 1:\nE: Unable to locate package nothing')
	})

	test('refuses a USER the image has no such user for', async ({ abortSignal }) => {
		// Arrange
		const dockerfile = dockerfileOf('FROM node:26-slim\nUSER nobody-here\n')
		const { sandbox } = await recordingSandbox()

		// Act
		const building = buildFromDockerfile({
			dockerfile,
			sandbox,
			archive: path.join(await temporaryDirectory(), 'image.tar'),
			log: () => undefined,
			abortSignal,
		})

		// Assert
		await expect(building).rejects.toThrow('Line 2 of the Dockerfile failed: USER nobody-here: the image has no user nobody-here.')
	})

	test('expands an ENV value with what was set before its line, as a Docker build does', async ({ abortSignal }) => {
		// Arrange
		const dockerfile = dockerfileOf('FROM node:26-slim\nENV A=before\nENV A=after B=$A\n')
		const { sandbox } = await recordingSandbox()
		const archive = path.join(await temporaryDirectory(), 'image.tar')

		// Act
		await buildFromDockerfile({ dockerfile, sandbox, archive, log: () => undefined, abortSignal })

		// Assert
		expect(await configOf(archive, abortSignal)).toMatchObject({ config: { Env: ['PATH=/usr/bin', 'BASE=yes', 'A=after', 'B=before'] } })
	})

	test('keeps a quoted or escaped $ in an ENV value, as a Docker build does', async ({ abortSignal }) => {
		// Arrange
		const dockerfile = dockerfileOf(`FROM node:26-slim\nENV A='$BASE' B=\\$BASE C="$BASE x"\n`)
		const { sandbox } = await recordingSandbox()
		const archive = path.join(await temporaryDirectory(), 'image.tar')

		// Act
		await buildFromDockerfile({ dockerfile, sandbox, archive, log: () => undefined, abortSignal })

		// Assert
		expect(await configOf(archive, abortSignal)).toMatchObject({
			config: { Env: ['PATH=/usr/bin', 'BASE=yes', 'A=$BASE', 'B=$BASE', 'C=yes x'] },
		})
	})

	test('refuses a COPY source that leaves the build context', async ({ abortSignal }) => {
		// Arrange
		const dockerfile = dockerfileOf('FROM node:26-slim\nCOPY ../../etc/passwd /copied\n')
		const { sandbox, commands } = await recordingSandbox()

		// Act
		const building = buildFromDockerfile({
			dockerfile,
			sandbox,
			archive: path.join(await temporaryDirectory(), 'image.tar'),
			log: () => undefined,
			abortSignal,
		})

		// Assert
		await expect(building).rejects.toThrow('Line 2 of the Dockerfile failed: COPY ../../etc/passwd leaves the build context.')
		expect(commands).toEqual([])
	})

	test('stops when its abort signal aborts while a step never ends', async () => {
		// Arrange
		const dockerfile = dockerfileOf('FROM node:26-slim\nRUN sleep infinity\n')
		const controller = new AbortController()
		const { sandbox } = await recordingSandbox()
		const hanging: BuildSandbox = {
			...sandbox,
			// Like a step that never ends on its own: only the abort settles it.
			run: (_command, abortSignal) =>
				new Promise((_resolve, reject) => {
					abortSignal.addEventListener('abort', () => {
						reject(abortSignal.reason)
					})
				}),
		}
		const building = buildFromDockerfile({
			dockerfile,
			sandbox: hanging,
			archive: path.join(await temporaryDirectory(), 'image.tar'),
			log: () => undefined,
			abortSignal: controller.signal,
		})

		// Act
		controller.abort(new Error('Shutting down.'))

		// Assert
		await expect(settlesWithin(building, promptly)).rejects.toThrow('Shutting down.')
	})
})

describe('expandVariables', () => {
	test('replaces $NAME and ${NAME}, with nothing for one that is not set, and keeps an escaped $', () => {
		// Act
		const expanded = expandVariables('${HOME}/bin:$PATH:$MISSING:\\$LITERAL', { HOME: '/root', PATH: '/usr/bin' })

		// Assert
		expect(expanded).toBe('/root/bin:/usr/bin::$LITERAL')
	})

	test('keeps what single quotes hold, expands in double quotes, and takes the quotes and escapes out', () => {
		// Arrange
		const variables = { NAME: 'world' }
		const values = [`'$NAME'`, '"$NAME and \\$NAME"', 'a\\ b', '"a\\b"', `"it's"`, `'say "hi"'`]

		// Act
		const expanded = values.map((value) => expandVariables(value, variables))

		// Assert
		expect(expanded).toEqual(['$NAME', 'world and $NAME', 'a b', 'a\\b', "it's", 'say "hi"'])
	})

	test('takes a default for a variable that is not set or empty, and an alternative for one that is', () => {
		// Arrange
		const variables = { SET: 'yes', EMPTY: '' }

		// Act
		const expanded = ['${SET:-no}', '${EMPTY:-no}', '${MISSING:-no}', '${SET:+on}', '${EMPTY:+on}'].map((value) =>
			expandVariables(value, variables),
		)

		// Assert
		expect(expanded).toEqual(['yes', 'no', 'no', 'on', ''])
	})
})
