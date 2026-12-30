import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { duration } from '@mesh-flow/duration'
import { ociArchitecture, readDockerfile, type Dockerfile, type Progress } from '@mesh-flow/sandbox-image'
import { settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { afterRunScript } from '../../src/image-build/after-run-script.mts'
import { buildFromDockerfile, type BuildCommand, type BuildSandbox } from '../../src/image-build/build-from-dockerfile.mts'
import { scriptName, shell } from '../../src/image-build/build-shell.mts'
import { copyIntoFolder, copyOntoPath } from '../../src/image-build/copy-script.mts'
import { rootfsBytesScript } from '../../src/image-build/rootfs-bytes.mts'
import { configOf } from '../support/oci-archives.mts'

const execFileAsync = promisify(execFile)
const promptly = duration.of('2s')

/** Where a build packs the root filesystem, in its sandbox's output folder. */
const layerFile = 'layer.tar'

function dockerfileOf(text: string): Dockerfile {
	const reading = readDockerfile(text)
	if (!reading.success) throw new Error(reading.problems.join('\n'))
	return reading.dockerfile
}

/** A script command's own arguments: after the shell, its script and the script's name. */
function scriptArgumentsOf(command: BuildCommand | undefined): readonly string[] | undefined {
	return command?.command.slice(shell.length + 2)
}

/**
 * Starts building `dockerfile` in `sandbox`, into a new archive, with the build context in `context`,
 * or an empty one.
 */
async function buildOf(
	dockerfile: Dockerfile,
	sandbox: BuildSandbox,
	abortSignal: AbortSignal,
	context?: string,
): Promise<{ readonly archive: string; readonly building: Promise<void> }> {
	const archive = path.join(await temporaryDirectory(), 'image.tar')
	const building = buildFromDockerfile({
		dockerfile,
		sandbox,
		context: context ?? (await temporaryDirectory()),
		archive,
		log: () => undefined,
		abortSignal,
	})
	return { archive, building }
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
		backendFolders: ['/.backend'],
		run: async (command) => {
			commands.push(command)
			if (options.fails?.(command) === true) throw new Error('it exited with 1:\nE: Unable to locate package nothing')
			if (command.command[0] === 'tar') {
				const empty = path.join(outputFolder, 'empty')
				await mkdir(empty, { recursive: true })
				await execFileAsync('tar', ['-cf', layerFile, '-C', empty, '.'], { cwd: outputFolder })
			}
			return { output: options.answers?.[command.command.join(' ')] ?? '' }
		},
	}
	return { sandbox, commands }
}

describe('buildFromDockerfile', () => {
	test("packs the image without the backend's own folders, which may change meanwhile", async ({ abortSignal }) => {
		// Arrange
		const { sandbox, commands } = await recordingSandbox()

		// Act
		const { building } = await buildOf(dockerfileOf('FROM node:26-slim\nRUN true\n'), sandbox, abortSignal)
		await building

		// Assert
		expect(commands.at(-1)?.command).toEqual(expect.arrayContaining(['tar', '--exclude=./.backend']))
	})

	test('reports packing the image, after sizing the root filesystem with du', async ({ abortSignal }) => {
		// Arrange
		const { sandbox } = await recordingSandbox()
		const sized: BuildSandbox = {
			...sandbox,
			run: async (command, runAbortSignal) =>
				command.command.includes(rootfsBytesScript) ? { output: 'bytes 4096\n' } : sandbox.run(command, runAbortSignal),
		}
		const updates: Progress[] = []

		// Act
		await buildFromDockerfile({
			dockerfile: dockerfileOf('FROM node:26-slim\nRUN true\n'),
			sandbox: sized,
			context: await temporaryDirectory(),
			archive: path.join(await temporaryDirectory(), 'image.tar'),
			log: () => undefined,
			progress: (update) => {
				updates.push(update)
			},
			abortSignal,
		})

		// Assert
		expect(updates).toContainEqual({ task: 'Packing the root filesystem', doneBytes: 0, totalBytes: 4096, state: 'running' })
		const ends = updates.filter(({ state }) => state !== 'running').map(({ task }) => task)
		expect(ends).toEqual([
			'Sizing the root filesystem',
			'Packing the root filesystem',
			'Copying the layer',
			'Hashing the layer',
			'Writing the image archive',
		])
	})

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

		// Act
		const { archive, building } = await buildOf(dockerfile, sandbox, abortSignal)
		await building

		// Assert
		const environment = { PATH: '/opt/tool/bin:/usr/bin', BASE: 'yes', TOOL_HOME: '/opt/tool', CHANNEL: 'stable' }
		expect(scriptArgumentsOf(commands[0])).toEqual(['/opt/tool', '0', '0'])
		expect(commands[0]).toMatchObject({ workingDirectory: '/', userId: 0, network: false })
		expect(scriptArgumentsOf(commands[1])).toEqual([copyIntoFolder, '/opt/tool', 'setup.sh'])
		expect(commands[2]).toEqual({
			command: ['/bin/sh', '-c', './setup.sh $CHANNEL'],
			environment,
			workingDirectory: '/opt/tool',
			userId: 0,
			groupId: 0,
			network: true,
		})
		expect(commands[6]).toMatchObject({ command: ['tool', '--version'], userId: 1000, groupId: 50, network: true })
		expect(await configOf(archive, abortSignal)).toMatchObject({
			config: { Env: ['PATH=/opt/tool/bin:/usr/bin', 'BASE=yes', 'TOOL_HOME=/opt/tool'], WorkingDir: '/opt/tool', User: 'app:staff' },
		})
	})

	test('ends what a RUN leaves running, from the root folder, as the RUN may have removed its own', async ({ abortSignal }) => {
		// Arrange
		const { sandbox, commands } = await recordingSandbox({ baseUser: '101' })

		// Act
		const { building } = await buildOf(dockerfileOf('FROM node:26-slim\nWORKDIR /work\nRUN service start\n'), sandbox, abortSignal)
		await building

		// Assert
		// The packing's own two commands, du and tar, come after them.
		const [run, end] = commands.slice(-4)
		expect(run?.command).toEqual([...shell, 'service start'])
		expect(end).toMatchObject({
			command: [...shell, afterRunScript, scriptName, '/work'],
			userId: 0,
			workingDirectory: '/',
			network: false,
		})
	})

	test('gives the platform arguments a value once an ARG names them, unless it has a default', async ({ abortSignal }) => {
		// Arrange
		const text = 'FROM node:26-slim\nARG TARGETARCH\nARG TARGETOS=other\nARG UNSET\nRUN true\n'
		const { sandbox, commands } = await recordingSandbox()

		// Act
		const { building } = await buildOf(dockerfileOf(text), sandbox, abortSignal)
		await building

		// Assert
		expect(commands[0]?.environment).toEqual({ PATH: '/usr/bin', BASE: 'yes', TARGETARCH: ociArchitecture(), TARGETOS: 'other' })
	})

	test('copies the one file a pattern matches onto the destination, and several into it', async ({ abortSignal }) => {
		// Arrange
		const context = await temporaryDirectory()
		for (const file of ['app-1.jar', 'a.txt', 'b.txt']) await writeFile(path.join(context, file), '')
		const { sandbox, commands } = await recordingSandbox()

		// Act
		const { building } = await buildOf(
			dockerfileOf('FROM node:26-slim\nCOPY app-*.jar /app.jar\nCOPY *.txt /texts\n'),
			sandbox,
			abortSignal,
			context,
		)
		await building

		// Assert
		expect(scriptArgumentsOf(commands[0])).toEqual([copyOntoPath, '/app.jar', 'app-1.jar'])
		expect(scriptArgumentsOf(commands[1])).toEqual([copyIntoFolder, '/texts', 'a.txt', 'b.txt'])
	})

	test("runs RUN steps as the base image's user, and WORKDIR and COPY as root, with the WORKDIR that user's", async ({ abortSignal }) => {
		// Arrange
		const dockerfile = dockerfileOf('FROM nginx-unprivileged:stable\nWORKDIR /site\nCOPY index.html ./\nRUN true\n')
		const { sandbox, commands } = await recordingSandbox({
			baseUser: '101',
			answers: { '/bin/sh -c id -g "$1" 2>/dev/null || echo 0 mesh-flow-build 101': '101\n' },
		})

		// Act
		const { archive, building } = await buildOf(dockerfile, sandbox, abortSignal)
		await building

		// Assert
		const [, makeFolder, copy, run] = commands
		expect(scriptArgumentsOf(makeFolder)).toEqual(['/site', '101', '101'])
		expect(makeFolder).toMatchObject({ userId: 0 })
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
		const { building } = await buildOf(dockerfile, sandbox, abortSignal)

		// Assert
		await expect(building).rejects.toThrow('Line 2 of the Dockerfile failed: it exited with 1:\nE: Unable to locate package nothing')
	})

	test('refuses a USER the image has no such user for', async ({ abortSignal }) => {
		// Arrange
		const dockerfile = dockerfileOf('FROM node:26-slim\nUSER nobody-here\n')
		const { sandbox } = await recordingSandbox()

		// Act
		const { building } = await buildOf(dockerfile, sandbox, abortSignal)

		// Assert
		await expect(building).rejects.toThrow('Line 2 of the Dockerfile failed: USER nobody-here: the image has no user nobody-here.')
	})

	test('expands an ENV value with what was set before its line, as a Docker build does', async ({ abortSignal }) => {
		// Arrange
		const dockerfile = dockerfileOf('FROM node:26-slim\nENV A=before\nENV A=after B=$A\n')
		const { sandbox } = await recordingSandbox()

		// Act
		const { archive, building } = await buildOf(dockerfile, sandbox, abortSignal)
		await building

		// Assert
		expect(await configOf(archive, abortSignal)).toMatchObject({ config: { Env: ['PATH=/usr/bin', 'BASE=yes', 'A=after', 'B=before'] } })
	})

	test('keeps a quoted or escaped $ in an ENV value, as a Docker build does', async ({ abortSignal }) => {
		// Arrange
		const dockerfile = dockerfileOf(`FROM node:26-slim\nENV A='$BASE' B=\\$BASE C="$BASE x"\n`)
		const { sandbox } = await recordingSandbox()

		// Act
		const { archive, building } = await buildOf(dockerfile, sandbox, abortSignal)
		await building

		// Assert
		expect(await configOf(archive, abortSignal)).toMatchObject({
			config: { Env: ['PATH=/usr/bin', 'BASE=yes', 'A=$BASE', 'B=$BASE', 'C=yes x'] },
		})
	})

	test('matches a COPY pattern in the build context as Docker does, names that start with a . too', async ({ abortSignal }) => {
		// Arrange
		const context = await temporaryDirectory()
		await mkdir(path.join(context, 'config'))
		await writeFile(path.join(context, 'config', '.npmrc'), 'fund=false\n')
		await writeFile(path.join(context, 'config', 'app.json'), '{}\n')
		const dockerfile = dockerfileOf('FROM node:26-slim\nCOPY config/* /etc/app/\n')
		const { sandbox, commands } = await recordingSandbox()

		// Act
		const { building } = await buildOf(dockerfile, sandbox, abortSignal, context)
		await building

		// Assert
		expect(scriptArgumentsOf(commands[0])).toEqual([copyIntoFolder, '/etc/app', 'config/.npmrc', 'config/app.json'])
	})

	test("refuses a COPY pattern that matches nothing, before it's copied", async ({ abortSignal }) => {
		// Arrange
		const dockerfile = dockerfileOf('FROM node:26-slim\nCOPY *.json /etc/app/\n')
		const { sandbox, commands } = await recordingSandbox()

		// Act
		const { building } = await buildOf(dockerfile, sandbox, abortSignal)

		// Assert
		await expect(building).rejects.toThrow(
			"Line 2 of the Dockerfile failed: COPY *.json matches no file that .dockerignore doesn't leave out.",
		)
		expect(commands).toEqual([])
	})

	test('leaves an ARG without a default unset, as a Docker build does', async ({ abortSignal }) => {
		// Arrange
		const dockerfile = dockerfileOf('FROM node:26-slim\nARG CHANNEL\nRUN echo "$CHANNEL"\n')
		const { sandbox, commands } = await recordingSandbox()

		// Act
		const { building } = await buildOf(dockerfile, sandbox, abortSignal)
		await building

		// Assert
		expect(commands[0]?.environment).not.toHaveProperty('CHANNEL')
	})

	test('refuses a COPY source that leaves the build context', async ({ abortSignal }) => {
		// Arrange
		const dockerfile = dockerfileOf('FROM node:26-slim\nCOPY ../../etc/passwd /copied\n')
		const { sandbox, commands } = await recordingSandbox()

		// Act
		const { building } = await buildOf(dockerfile, sandbox, abortSignal)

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
		const { building } = await buildOf(dockerfile, hanging, controller.signal)

		// Act
		controller.abort(new Error('Shutting down.'))

		// Assert
		await expect(settlesWithin(building, promptly)).rejects.toThrow('Shutting down.')
	})
})
