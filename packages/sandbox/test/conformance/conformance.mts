import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { duration } from '@mesh-flow/duration'
import { baseImageDigest, ociArchitecture, pinnedImage, writeOciArchive } from '@mesh-flow/sandbox-image'
import { settlesWithin, temporaryDirectory } from '@mesh-flow/test-support'
import { afterAll, describe, expect, onTestFinished, test } from 'vitest'
import ts from 'typescript'
import { z } from 'zod'
import type { BackendName } from '../../src/backend-name.mts'
import { builtImageReference } from '../../src/built-image.mts'
import { prepareRootfs } from '../../src/gvisor/rootfs.mts'
import type { SandboxBackend } from '../../src/sandbox-backend.mts'
import type { Sandbox } from '../../src/sandbox.mts'
import type { SandboxSpecification } from '../../src/sandbox-specification.mts'
import { testBuildProxy } from '../support/build-proxy.mts'
import { blobFile, unpackArchive } from '../support/oci-archives.mts'

const execFileAsync = promisify(execFile)
const stub = guestScript('stub.mts')
const probe = guestScript('probe.mts')
const stateDirectory = '/var/tmp/conformance'
const stubLog = '/var/tmp/stub.log'
/** A script from `guest/`, transpiled to JavaScript for the image's own Node. */
function guestScript(name: string): string {
	const source = readFileSync(new URL(`guest/${name}`, import.meta.url), 'utf8')
	const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
	return ts.transpileModule(source, { compilerOptions }).outputText
}

const Waiting = z.object({ pid: z.number(), token: z.string(), checksum: z.string() })
const Done = Waiting.extend({ answer: z.object({ approved: z.boolean() }), stack: z.string() })

/** Which backends to run against: `MESH_FLOW_SANDBOX_TESTS=gvisor,microsandbox,e2b`. */
export function conformanceEnabled(backend: BackendName): boolean {
	return (process.env.MESH_FLOW_SANDBOX_TESTS ?? '').split(',').includes(backend)
}

/** How long a step with a whole image, such as unpacking or importing it, may take. */
const imageStep = duration.of('5m')

/** How long a pause or a resume may take. */
const pauseStep = duration.of('2m')

/** How long a build of one of the tests' Dockerfiles may take. */
const buildTimeout = duration.of('8m')

/** How long a test may take that builds an image and starts a sandbox from it. */
const buildTestTimeout = duration.of('15m')

/** How long a test may take that builds or imports one image. */
const imageTestTimeout = duration.of('10m')

/** How long a test may take that stops a build halfway. */
const stopTestTimeout = duration.of('5m')

/** How long an aborted or closed build may take to settle: it only has its sandbox to remove. */
const buildStops = duration.of('30s')

/** How long a build step runs before the tests that stop a build halfway stop it. */
const stepRunsFor = duration.of('2s')

/** The tag the image built from a Dockerfile is named by: any will do, as nothing else builds it. */
const builtImageTag = 'e'.repeat(64)

/** How long a test's build proxy may live: longer than any build test runs. */
const buildProxyLifetime = duration.of('20m')

function timeout(time = duration.of('1m')): AbortSignal {
	return time.toAbortSignal()
}

/** Reads a JSON file in the sandbox, again and again until it is there and valid, for a minute. */
async function pollJson<Value>(schema: z.ZodType<Value>, sandbox: Sandbox, file: string): Promise<Value> {
	const deadline = Date.now() + 60_000
	for (;;) {
		try {
			return schema.parse(JSON.parse(await sandbox.readFile(file, timeout())))
		} catch (error) {
			if (Date.now() > deadline) throw error
			await sleep(duration.of('500ms').to('ms'))
		}
	}
}

/**
 * Runs one step of a test, and names it when it fails: a timeout alone doesn't say which await
 * hung. The error keeps the original as its cause.
 */
async function step<Result>(name: string, run: () => Promise<Result>): Promise<Result> {
	const started = performance.now()
	try {
		return await run()
	} catch (error) {
		const elapsed = Math.round(performance.now() - started)
		throw new Error(`Step "${name}" failed after ${String(elapsed)} ms.`, { cause: error })
	}
}

const OciIndex = z.object({ manifests: z.tuple([z.object({ digest: z.string() })]) })
const OciManifest = z.object({ layers: z.tuple([z.object({ digest: z.string() })]) })

/** The paths in the one layer of the OCI archive at `archive`. */
async function layerEntries(archive: string, abortSignal: AbortSignal): Promise<string[]> {
	const folder = await temporaryDirectory()
	await unpackArchive(archive, folder, abortSignal)
	const read = (file: string) => readFile(file, { encoding: 'utf8', signal: abortSignal })
	const index = OciIndex.parse(JSON.parse(await read(path.join(folder, 'index.json'))))
	const manifest = OciManifest.parse(JSON.parse(await read(blobFile(folder, index.manifests[0].digest))))
	const layer = blobFile(folder, manifest.layers[0].digest)
	const { stdout } = await execFileAsync('tar', ['-tf', path.basename(layer)], {
		cwd: path.dirname(layer),
		signal: abortSignal,
		maxBuffer: layerListingBytes,
	})
	return stdout.split('\n').filter((entry) => entry !== '')
}

/** How much a layer's listing may hold: a whole Node.js image lists tens of thousands of paths. */
const layerListingBytes = 64 * 1024 * 1024

/** What a test build's sandbox has. */
const buildResources = { cpus: 1, memoryMb: 1024 }

/** What a build logs as the first of its steps starts, when it has one step. */
const oneStepStarts = 'Step 1 of 1'

/**
 * Starts a build of `FROM image` and one `RUN command`, into `archiveName` in a folder of its own,
 * and tells when its step starts.
 */
async function startBuild(
	backend: SandboxBackend,
	options: { readonly image: string; readonly command: string; readonly archiveName: string; readonly abortSignal: AbortSignal },
): Promise<{ readonly building: Promise<void>; readonly stepStarted: Promise<undefined> }> {
	const scratch = await temporaryDirectory()
	const dockerfile = path.join(scratch, 'Dockerfile')
	await writeFile(dockerfile, `FROM ${options.image}\nRUN ${options.command}\n`)
	const { promise: stepStarted, resolve: markStepStarted } = Promise.withResolvers<undefined>()
	const building = backend.buildImage({
		dockerfile,
		proxy: await testBuildProxy(options.abortSignal),
		context: scratch,
		archive: path.join(scratch, options.archiveName),
		...buildResources,
		log: (line) => {
			if (line.startsWith(oneStepStarts)) markStepStarted(undefined)
		},
		abortSignal: options.abortSignal,
	})
	// Seen once it settles, so the test's own assertions decide what it should have done.
	building.catch(() => undefined)
	return { building, stepStarted }
}

/** Starts a build of one step that runs for ten minutes, on `image`, and resolves once that step has run a while. */
async function longBuild(backend: SandboxBackend, image: string, abortSignal: AbortSignal): Promise<{ readonly building: Promise<void> }> {
	const { building, stepStarted } = await startBuild(backend, { image, command: 'sleep 600', archiveName: 'image.tar', abortSignal })
	await Promise.race([stepStarted, building])
	await sleep(stepRunsFor.to('ms'))
	return { building }
}

/** What a failure needs to tell: whether the stub still runs, what it wrote, and the state files. */
async function stubState(sandbox: Sandbox, pid: number): Promise<string> {
	const script = `head -n 3 /proc/${String(pid)}/status 2>&1; echo '--- log'; cat ${stubLog} 2>&1; echo '--- files'; ls -la ${stateDirectory} 2>&1`
	const result = await sandbox.exec(['sh', '-c', script], { abortSignal: timeout() }).catch((error: unknown) => ({ stdout: String(error) }))
	return result.stdout
}

/**
 * The checks every backend has to pass, from the pause POCs: a pending await survives a pause
 * in the same process, memory and stack; there is no network but loopback; list, remove and close
 * leave nothing behind. Needs a real backend, so it only runs when enabled.
 *
 * @param image - An image with Node 26, such as `node:26-slim`.
 */
export function describeConformance(name: BackendName, open: () => SandboxBackend, image: string): void {
	const specification: SandboxSpecification = { image, ...buildResources }

	describe.skipIf(!conformanceEnabled(name))(`${name} conformance`, () => {
		const backend = open()
		afterAll(() => backend.close(timeout()))

		/** Removes the sandbox when the test ends, also when an assertion fails. */
		function cleanUp(id: string): void {
			onTestFinished(() => backend.remove(id, timeout()))
		}

		test('a pending await resolves after pause and resume, in the same process, memory and stack', async () => {
			// Arrange
			// The first sandbox of a run also pulls the image.
			const sandbox = await step('create the sandbox', () => backend.create(specification, timeout()))
			cleanUp(sandbox.id)
			await step('write the stub', () => sandbox.writeFile('/var/tmp/stub.mjs', stub, timeout()))
			await step('start the stub', () =>
				sandbox.startInBackground(['node', '/var/tmp/stub.mjs'], {
					abortSignal: timeout(),
					environment: { STATE_DIR: stateDirectory },
					logFile: stubLog,
				}),
			)
			const waiting = await step('wait for the stub to wait', () => pollJson(Waiting, sandbox, `${stateDirectory}/waiting.json`))

			// Act
			const paused = await step('pause', () => sandbox.pause(timeout(pauseStep)))
			const resumed = await step('resume', () => backend.resume(paused, timeout(pauseStep)))
			await step('write the answer', () =>
				resumed.writeFile(`${stateDirectory}/answer.json`, JSON.stringify({ approved: true }), timeout()),
			)
			const done = await step('wait for the stub to finish', () =>
				pollJson(Done, resumed, `${stateDirectory}/done.json`).catch(async (error: unknown) => {
					throw new Error(`The stub didn't finish. ${await stubState(resumed, waiting.pid)}`, { cause: error })
				}),
			)

			// Assert
			expect(done).toMatchObject({ pid: waiting.pid, token: waiting.token, checksum: waiting.checksum, answer: { approved: true } })
			expect(done.stack).toContain('at input')
			expect(done.stack).toContain('at async loop')
			expect(done.stack).toContain('at async workflow')
		})

		test('the specification environment reaches every command', async () => {
			// Arrange
			const sandbox = await backend.create({ ...specification, environment: { MESH_FLOW_CHECK: 'present' } }, timeout())
			cleanUp(sandbox.id)

			// Act
			const result = await sandbox.exec(['sh', '-c', 'echo "$MESH_FLOW_CHECK $EXTRA"'], {
				abortSignal: timeout(),
				environment: { EXTRA: 'too' },
			})

			// Assert
			expect(result.stdout.trim()).toBe('present too')
		})

		test('writes bytes as they are, every byte value, such as a package the engine staged', async () => {
			// Arrange
			const sandbox = await backend.create(specification, timeout())
			cleanUp(sandbox.id)
			const bytes = Uint8Array.from({ length: 256 }, (_value, index) => index)

			// Act
			await sandbox.writeFile('/var/tmp/bytes.bin', bytes, timeout())
			const result = await sandbox.exec(
				['node', '-e', "process.stdout.write(require('fs').readFileSync('/var/tmp/bytes.bin').toString('hex'))"],
				{
					abortSignal: timeout(),
				},
			)

			// Assert
			expect(result.stdout).toBe(Buffer.from(bytes).toString('hex'))
		})

		test('reaches no host, but loopback works', async () => {
			// Arrange
			const sandbox = await backend.create(specification, timeout())
			cleanUp(sandbox.id)
			await sandbox.writeFile('/var/tmp/probe.mjs', probe, timeout())

			// Act
			const result = await sandbox.exec(['node', '/var/tmp/probe.mjs', 'registry.npmjs.org', 'example.com'], { abortSignal: timeout() })

			// Assert
			const probed = z.object({ hosts: z.record(z.string(), z.string()), loopback: z.string() }).parse(JSON.parse(result.stdout))
			expect(probed).toEqual({ hosts: { 'registry.npmjs.org': '000', 'example.com': '000' }, loopback: 'ok' })
		})

		test('list shows a paused sandbox until it is removed', async () => {
			// Arrange
			const sandbox = await backend.create(specification, timeout())
			await sandbox.pause(timeout(pauseStep))

			// Act
			const before = await backend.list(timeout())
			await backend.remove(sandbox.id, timeout())
			const after = await backend.list(timeout())

			// Assert
			expect(before).toContainEqual({ id: sandbox.id, state: 'paused' })
			expect(after.map((held) => held.id)).not.toContain(sandbox.id)
		})

		test('close removes the sandboxes it still runs', async () => {
			// Arrange
			const own = open()
			const sandbox = await own.create(specification, timeout())

			// Act
			await own.close(timeout())

			// Assert
			expect((await backend.list(timeout())).map((held) => held.id)).not.toContain(sandbox.id)
		})

		// E2B builds templates itself. Builds aren't tested on Windows and macOS yet: there the
		// microsandbox CI job has no build tests (see the engine README).
		const buildsImagesItself = name !== 'e2b' && process.platform === 'linux'

		test.skipIf(!buildsImagesItself)(
			'creates a sandbox from an imported image, and not once it is removed',
			async () => {
				// Arrange
				const scratch = await temporaryDirectory()
				const rootfs = await step('unpack the base image', () => prepareRootfs(scratch, image, timeout(imageStep)))
				await writeFile(path.join(rootfs.path, 'built-by-mesh-flow'), 'yes\n')
				const archive = path.join(scratch, 'image.tar')
				await step('pack the archive', () => writeOciArchive({ ...rootfs, rootfs: rootfs.path, archive, abortSignal: timeout(imageStep) }))
				const reference = builtImageReference('d'.repeat(64))

				// Act
				await step('import the image', () => backend.importImage(archive, reference, timeout(imageStep)))
				onTestFinished(() => backend.removeImage(reference, timeout()))
				const imported = await backend.hasImage(reference, timeout())
				const listed = await backend.builtImages(timeout())
				const sandbox = await step('create the sandbox', () => backend.create({ ...specification, image: reference }, timeout()))
				cleanUp(sandbox.id)
				const result = await sandbox.exec(['cat', '/built-by-mesh-flow'], { abortSignal: timeout() })
				await sandbox.destroy(timeout())
				await backend.removeImage(reference, timeout())

				// Assert
				expect(imported).toBe(true)
				expect(listed).toContain(reference)
				expect(result.stdout).toBe('yes\n')
				expect(await backend.hasImage(reference, timeout())).toBe(false)
				expect(await backend.builtImages(timeout())).not.toContain(reference)
				await expect(backend.create({ ...specification, image: reference }, timeout())).rejects.toThrow()
			},
			imageTestTimeout.to('ms'),
		)

		test.skipIf(!buildsImagesItself)(
			'builds an image from a Dockerfile itself, which a sandbox is then created from',
			async () => {
				// Arrange
				const scratch = await temporaryDirectory()
				const context = path.join(scratch, 'context')
				await mkdir(path.join(context, 'scripts'), { recursive: true })
				await writeFile(path.join(context, 'greeting.txt'), 'from the context\n')
				await writeFile(path.join(context, 'with space.txt'), 'spaced\n')
				await writeFile(path.join(context, 'scripts', 'tool.sh'), '#!/bin/sh\necho tool ran\n', { mode: 0o755 })
				await mkdir(path.join(context, 'config'))
				await writeFile(path.join(context, 'config', '.npmrc'), 'fund=false\n')
				await writeFile(path.join(context, 'config', 'app.json'), '{}\n')
				await mkdir(path.join(context, 'overlay', 'bin'), { recursive: true })
				await writeFile(path.join(context, 'overlay', 'bin', 'overlay.txt'), 'through the link\n')
				const dockerfile = path.join(scratch, 'Dockerfile')
				await writeFile(
					dockerfile,
					[
						`FROM ${image}`,
						'ARG GREETING=hello',
						'ENV TOOL=installed',
						'WORKDIR /workspace',
						'COPY greeting.txt ./',
						// A file that's there already takes the copy's mode.
						'RUN mkdir /opt/scripts && echo old > /opt/scripts/tool.sh && chmod 600 /opt/scripts/tool.sh',
						'COPY scripts/ /opt/scripts/',
						'COPY ["with space.txt", "/spaced/"]',
						'COPY config/* /etc/app/',
						// The image's /bin is a link to usr/bin, which a COPY keeps, and writes through.
						'COPY overlay/ /',
						'RUN echo "$GREETING, $TOOL" > built && cat greeting.txt >> built',
						`RUN node -e "fetch('https://registry.npmjs.org/-/ping').then((response) => console.log(response.status))" > reached`,
						'USER nobody',
						'WORKDIR /tmp/made-for-nobody',
						'RUN id -u > /tmp/uid && touch written-by-nobody',
						'USER root',
						// What a step leaves running ends with it.
						'RUN (while :; do echo on >> /tmp/left-running; sleep 0.1; done) > /dev/null 2>&1 &',
						'RUN rm -f /tmp/left-running && sleep 1 && test ! -e /tmp/left-running',
						'ARG TARGETARCH',
						'RUN echo "$TARGETARCH" > /tmp/architecture',
						// One match goes onto the path, and through a link there onto the file it leads to.
						'RUN touch /opt/real && ln -s real /opt/link',
						'COPY greeting.* /opt/link',
						// A step may remove the folder it runs in.
						'WORKDIR /tmp/removed',
						'RUN rm -rf /tmp/removed',
						'RUN pwd',
						'WORKDIR /workspace',
						'',
					].join('\n'),
				)
				const archive = path.join(scratch, 'image.tar')
				const reference = builtImageReference(builtImageTag)
				const log: string[] = []
				const proxyLog: string[] = []
				const proxy = await testBuildProxy(timeout(buildProxyLifetime), (line) => proxyLog.push(line))

				// Act
				await step('build the image', () =>
					backend.buildImage({
						dockerfile,
						proxy,
						context,
						archive,
						...buildResources,
						log: (line) => log.push(line),
						abortSignal: timeout(buildTimeout),
					}),
				)
				await step('import the image', () => backend.importImage(archive, reference, timeout(imageStep)))
				onTestFinished(() => backend.removeImage(reference, timeout()))
				const sandbox = await step('create the sandbox', () => backend.create({ ...specification, image: reference }, timeout()))
				cleanUp(sandbox.id)
				const built = await sandbox.exec(['cat', '/workspace/built', '/tmp/uid', '/spaced/with space.txt', '/etc/app/.npmrc'], {
					abortSignal: timeout(),
				})
				const reached = await sandbox.exec(['cat', '/workspace/reached'], { abortSignal: timeout() })
				const tool = await sandbox.exec(['/opt/scripts/tool.sh'], { abortSignal: timeout() })
				const overlay = await sandbox.exec(['sh', '-c', 'readlink /bin && cat /usr/bin/overlay.txt'], { abortSignal: timeout() })
				const linked = await sandbox.exec(['sh', '-c', 'readlink /opt/link && cat /opt/real /tmp/architecture'], { abortSignal: timeout() })
				const environment = await sandbox.exec(['sh', '-c', 'echo "$TOOL $GREETING"'], { abortSignal: timeout() })
				await sandbox.destroy(timeout())

				// Assert
				expect(built.stdout).toBe('hello, installed\nfrom the context\n65534\nspaced\nfund=false\n')
				// Nothing of the build's own, or of the backend's, is in the layer.
				expect((await layerEntries(archive, timeout())).filter((entry) => entry.includes('.mesh-flow'))).toEqual([])
				expect(tool.stdout).toBe('tool ran\n')
				expect(overlay.stdout).toBe('usr/bin\nthrough the link\n')
				expect(linked.stdout).toBe(`real\nfrom the context\n${ociArchitecture()}\n`)
				// ENV stays in the image, and an ARG only in the build.
				expect(environment.stdout).toBe('installed \n')
				expect(log).toContain('Step 10 of 25: line 11, RUN')
				// A RUN reaches the internet only through the build proxy.
				expect(reached.stdout).toBe('200\n')
				// microsandbox tunnels to the address the VM resolved; the proxy goes by the name in the TLS handshake.
				expect(proxyLog).toEqual(['Reached registry.npmjs.org:443.'])
			},
			buildTestTimeout.to('ms'),
		)

		test.skipIf(!buildsImagesItself)(
			'builds two images asked for at once, one after the other',
			async () => {
				// Arrange
				// Long enough that the first build still runs when the second is asked for.
				const command = 'sleep 3'
				const first = await startBuild(backend, { image, command, archiveName: 'first.tar', abortSignal: timeout(buildTimeout) })
				await Promise.race([first.stepStarted, first.building])
				let firstSettled = false
				const markFirstSettled = () => {
					firstSettled = true
				}
				first.building.then(markFirstSettled, markFirstSettled)

				// Act
				// A build starts by clearing what builds before it left, so it must not clear one that runs.
				const second = await startBuild(backend, { image, command, archiveName: 'second.tar', abortSignal: timeout(buildTimeout) })
				const secondStepStarted = second.stepStarted.then(() => firstSettled)

				// Assert
				await expect(Promise.all([first.building, second.building])).resolves.toEqual([undefined, undefined])
				expect(await secondStepStarted).toBe(true)
			},
			imageTestTimeout.to('ms'),
		)

		test.skipIf(!buildsImagesItself)(
			"fails a RUN that reaches for what the build proxy refuses, such as the cloud's metadata address",
			async () => {
				// Arrange
				const scratch = await temporaryDirectory()
				const dockerfile = path.join(scratch, 'Dockerfile')
				await writeFile(
					dockerfile,
					`FROM ${image}\nRUN node -e "fetch('http://169.254.169.254/latest/meta-data/').then((response) => process.exit(response.ok ? 0 : 1))"\n`,
				)
				const proxyLog: string[] = []
				const proxy = await testBuildProxy(timeout(buildProxyLifetime), (line) => proxyLog.push(line))

				// Act
				const building = backend.buildImage({
					dockerfile,
					proxy,
					context: scratch,
					archive: path.join(scratch, 'image.tar'),
					...buildResources,
					log: () => undefined,
					abortSignal: timeout(buildTimeout),
				})

				// Assert
				await expect(building).rejects.toThrow('Line 2 of the Dockerfile failed')
				// The proxy refuses it; microsandbox already keeps the VM off the metadata address itself.
				expect(proxyLog.filter((line) => line.startsWith('Reached '))).toEqual([])
			},
			imageTestTimeout.to('ms'),
		)

		test.skipIf(!buildsImagesItself)(
			"builds on the base image pinned to the digest it's given, and removes that pull once done",
			async () => {
				// Arrange
				const scratch = await temporaryDirectory()
				const dockerfile = path.join(scratch, 'Dockerfile')
				await writeFile(dockerfile, `FROM ${image}\nRUN true\n`)
				const lookedUp = await baseImageDigest(image, timeout())
				if (!lookedUp.success) throw new Error(lookedUp.problem)
				const pinned = pinnedImage(image, lookedUp.digest)
				// What an earlier run left would be there before the build, and kept.
				await backend.removeImage(pinned, timeout())
				const log: string[] = []

				// Act
				await backend.buildImage({
					dockerfile,
					proxy: await testBuildProxy(timeout(buildProxyLifetime)),
					context: scratch,
					archive: path.join(scratch, 'image.tar'),
					baseDigest: lookedUp.digest,
					...buildResources,
					log: (line) => log.push(line),
					abortSignal: timeout(buildTimeout),
				})

				// Assert
				expect(log).toContain(`Pulling ${pinned}.`)
				expect(await backend.hasImage(pinned, timeout())).toBe(false)
			},
			imageTestTimeout.to('ms'),
		)

		test.skipIf(!buildsImagesItself)(
			'keeps a pinned base image that was there before the build, for the sandboxes on it',
			async () => {
				// Arrange
				const scratch = await temporaryDirectory()
				const dockerfile = path.join(scratch, 'Dockerfile')
				await writeFile(dockerfile, `FROM ${image}\nRUN true\n`)
				const lookedUp = await baseImageDigest(image, timeout())
				if (!lookedUp.success) throw new Error(lookedUp.problem)
				const pinned = pinnedImage(image, lookedUp.digest)
				const sandbox = await step('create a sandbox on the pinned image', () =>
					backend.create({ ...specification, image: pinned }, timeout(imageStep)),
				)
				// The sandbox first, then its image, so a later run doesn't find the image there already.
				onTestFinished(async () => {
					await backend.remove(sandbox.id, timeout())
					await backend.removeImage(pinned, timeout())
				})
				const paused = await sandbox.pause(timeout())

				// Act
				await backend.buildImage({
					dockerfile,
					proxy: await testBuildProxy(timeout(buildProxyLifetime)),
					context: scratch,
					archive: path.join(scratch, 'image.tar'),
					baseDigest: lookedUp.digest,
					...buildResources,
					log: () => undefined,
					abortSignal: timeout(buildTimeout),
				})

				// Assert
				const resumed = await backend.resume(paused, timeout())
				const answer = await resumed.exec(['echo', 'still here'], { abortSignal: timeout() })
				expect(answer.stdout).toBe('still here\n')
				expect(await backend.hasImage(pinned, timeout())).toBe(true)
			},
			imageTestTimeout.to('ms'),
		)

		test.skipIf(!buildsImagesItself)(
			'stops building an image promptly when the build is aborted halfway',
			async () => {
				// Arrange
				const controller = new AbortController()
				const { building } = await longBuild(backend, image, controller.signal)

				// Act
				controller.abort(new Error('Shutting down.'))

				// Assert
				await expect(settlesWithin(building, buildStops)).rejects.toThrow('Shutting down.')
			},
			stopTestTimeout.to('ms'),
		)

		test.skipIf(!buildsImagesItself)(
			'stops a build halfway when the backend closes, and closes once its sandbox is removed',
			async () => {
				// Arrange
				const own = open()
				onTestFinished(() => own.close(timeout()))
				const { building } = await longBuild(own, image, timeout(imageStep))

				let buildSettled = false
				building
					.catch(() => undefined)
					.finally(() => {
						buildSettled = true
					})

				// Act
				const closing = own.close(timeout(buildStops))

				// Assert
				await expect(settlesWithin(closing, buildStops)).resolves.toBeUndefined()
				// Its sandbox is gone by then: the build has stopped and removed it.
				expect(buildSettled).toBe(true)
				await expect(building).rejects.toThrow('The sandbox backend was closed.')
			},
			stopTestTimeout.to('ms'),
		)
	})
}
