import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { duration } from '@mesh-flow/duration'
import { writeOciArchive } from '@mesh-flow/sandbox-image'
import { afterAll, describe, expect, onTestFinished, test } from 'vitest'
import ts from 'typescript'
import { z } from 'zod'
import type { BackendName } from '../../src/backend-name.mts'
import { builtImageReference } from '../../src/built-image.mts'
import { prepareRootfs } from '../../src/gvisor/rootfs.mts'
import type { SandboxBackend } from '../../src/sandbox-backend.mts'
import type { Sandbox } from '../../src/sandbox.mts'
import type { SandboxSpecification } from '../../src/sandbox-specification.mts'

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
	const specification: SandboxSpecification = { image, cpus: 1, memoryMb: 1024 }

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
			const paused = await step('pause', () => sandbox.pause(timeout(duration.of('2m'))))
			const resumed = await step('resume', () => backend.resume(paused, timeout(duration.of('2m'))))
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
			await sandbox.pause(timeout(duration.of('2m')))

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

		// E2B builds templates itself, and the archive is made with GNU tar.
		test.skipIf(name === 'e2b' || process.platform !== 'linux')(
			'creates a sandbox from an imported image, and not once it is removed',
			async () => {
				// Arrange
				const scratch = await mkdtemp(path.join(tmpdir(), 'mesh-flow-built-image-'))
				onTestFinished(() => rm(scratch, { recursive: true, force: true }))
				const rootfs = await step('unpack the base image', () => prepareRootfs(scratch, image, timeout(duration.of('5m'))))
				await writeFile(path.join(rootfs.path, 'built-by-mesh-flow'), 'yes\n')
				const archive = path.join(scratch, 'image.tar')
				await step('pack the archive', () =>
					writeOciArchive({ ...rootfs, rootfs: rootfs.path, out: archive, abortSignal: timeout(duration.of('5m')) }),
				)
				const reference = builtImageReference('d'.repeat(64))

				// Act
				await step('import the image', () => backend.importImage(archive, reference, timeout(duration.of('5m'))))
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
			duration.of('10m').to('ms'),
		)

		test.skipIf(name === 'e2b' || process.platform !== 'linux')(
			'builds an image from a Dockerfile itself, which a sandbox is then created from',
			async () => {
				// Arrange
				const scratch = await mkdtemp(path.join(tmpdir(), 'mesh-flow-build-'))
				onTestFinished(() => rm(scratch, { recursive: true, force: true }))
				const context = path.join(scratch, 'context')
				await mkdir(path.join(context, 'scripts'), { recursive: true })
				await writeFile(path.join(context, 'greeting.txt'), 'from the context\n')
				await writeFile(path.join(context, 'scripts', 'tool.sh'), '#!/bin/sh\necho tool ran\n', { mode: 0o755 })
				const dockerfile = path.join(scratch, 'Dockerfile')
				await writeFile(
					dockerfile,
					[
						`FROM ${image}`,
						'ARG GREETING=hello',
						'ENV TOOL=installed',
						'WORKDIR /workspace',
						'COPY greeting.txt ./',
						'COPY scripts/ /opt/scripts/',
						'RUN echo "$GREETING, $TOOL" > built && cat greeting.txt >> built',
						'USER nobody',
						'RUN id -u > /tmp/uid',
						'USER root',
						'',
					].join('\n'),
				)
				const archive = path.join(scratch, 'image.tar')
				const reference = builtImageReference('e'.repeat(64))
				const log: string[] = []

				// Act
				await step('build the image', () =>
					backend.buildImage({
						dockerfile,
						context,
						out: archive,
						cpus: 1,
						memoryMb: 1024,
						log: (line) => log.push(line),
						abortSignal: timeout(duration.of('8m')),
					}),
				)
				await step('import the image', () => backend.importImage(archive, reference, timeout(duration.of('5m'))))
				onTestFinished(() => backend.removeImage(reference, timeout()))
				const sandbox = await step('create the sandbox', () => backend.create({ ...specification, image: reference }, timeout()))
				cleanUp(sandbox.id)
				const built = await sandbox.exec(['cat', '/workspace/built', '/tmp/uid'], { abortSignal: timeout() })
				const tool = await sandbox.exec(['/opt/scripts/tool.sh'], { abortSignal: timeout() })
				const environment = await sandbox.exec(['sh', '-c', 'echo "$TOOL $GREETING"'], { abortSignal: timeout() })
				await sandbox.destroy(timeout())

				// Assert
				expect(built.stdout).toBe('hello, installed\nfrom the context\n65534\n')
				expect(tool.stdout).toBe('tool ran\n')
				// ENV stays in the image, and an ARG only in the build.
				expect(environment.stdout).toBe('installed \n')
				expect(log).toContain('Step 6 of 9: line 7, RUN')
			},
			duration.of('15m').to('ms'),
		)

		test.skipIf(name === 'e2b' || process.platform !== 'linux')(
			'stops building an image promptly when the build is aborted halfway',
			async () => {
				// Arrange
				const scratch = await mkdtemp(path.join(tmpdir(), 'mesh-flow-build-'))
				onTestFinished(() => rm(scratch, { recursive: true, force: true }))
				const dockerfile = path.join(scratch, 'Dockerfile')
				await writeFile(dockerfile, `FROM ${image}\nRUN sleep 600\n`)
				const controller = new AbortController()
				const building = backend.buildImage({
					dockerfile,
					context: scratch,
					out: path.join(scratch, 'image.tar'),
					cpus: 1,
					memoryMb: 1024,
					log: (line) => {
						if (line.startsWith('Step 1 of 1')) {
							setTimeout(() => {
								controller.abort(new Error('Shutting down.'))
							}, 2000)
						}
					},
					abortSignal: controller.signal,
				})

				// Act
				const settled = await Promise.race([
					building.then(
						() => 'built',
						(error: unknown) => (error instanceof Error ? error.message : String(error)),
					),
					sleep(duration.of('3m').to('ms')).then(() => 'still building'),
				])

				// Assert
				expect(settled).toBe('Shutting down.')
			},
			duration.of('5m').to('ms'),
		)
	})
}
