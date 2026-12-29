import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { duration } from '@mesh-flow/duration'
import { neverSettles, settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { beforeEach, describe, expect, onTestFinished, vi } from 'vitest'
import { builtImageReference } from '../../src/built-image.mts'
import type { SandboxSpecification } from '../../src/sandbox-specification.mts'

interface FakeVm {
	readonly name: string
	readonly kill: () => Promise<void>
}

const sdk = vi.hoisted(() => {
	const state = { resolveCreate: (_vm: FakeVm) => undefined as unknown }
	const builder = {
		image: () => builder,
		cpus: () => builder,
		memory: () => builder,
		envs: () => builder,
		network: () => builder,
		interceptTls: () => builder,
		volume: () => builder,
		proxy: () => builder,
		create: () =>
			new Promise<FakeVm>((resolve) => {
				state.resolveCreate = resolve
			}),
	}
	class ImageNotFoundError extends Error {}
	return {
		state,
		remove: vi.fn((_name: string) => Promise.resolve()),
		Sandbox: { builder: () => builder },
		ImageNotFoundError,
		Image: {
			list: (): Promise<{ reference: string }[]> => Promise.resolve([]),
			// An import the SDK never finishes: hoisted above the imports, so without neverSettles.
			load: vi.fn((_archive: string, _options: { tag: string }) => new Promise<void>(() => undefined)),
			remove: vi.fn((_reference: string): Promise<undefined> => Promise.reject(new ImageNotFoundError('gone'))),
		},
	}
})

vi.mock('microsandbox', () => ({
	Sandbox: { builder: sdk.Sandbox.builder, remove: sdk.remove, listWith: () => Promise.resolve({ sandboxes: [] }) },
	Snapshot: { list: () => Promise.resolve([]) },
	NetworkPolicy: { none: () => ({}) },
	Image: sdk.Image,
	ImageNotFoundError: sdk.ImageNotFoundError,
}))

const { microsandboxBackend } = await import('../../src/microsandbox/microsandbox.backend.mts')

const specification: SandboxSpecification = { image: 'node:26-slim', cpus: 1, memoryMb: 512 }

/** What the base image's tag points at when a test builds. */
const baseDigest = `sha256:${'1'.repeat(64)}`

/** How long a close may take once the SDK's work it waits for is let go. */
const promptly = duration.of('2s')

/** How long a close at the end of a test may take, with nothing left that never settles. */
const closeTimeout = duration.of('100ms')

/** How long a close or a call may take when the test checks what it waits for. */
const closeWaitsFor = duration.of('5s')

/** Long enough for the backend to get to its next await, before the test goes on. */
const oneMacrotask = duration.of('20ms')

/** When a caller gives up on what the SDK never finishes. */
const givesUpAfter = duration.of('100ms')

/** How many callers import one image at the same time. */
const callers = 3

describe('microsandbox backend, on a fake SDK', () => {
	beforeEach(() => {
		sdk.remove.mockClear()
		sdk.Image.load.mockClear()
		sdk.Image.remove.mockClear()
		vi.restoreAllMocks()
	})

	test('close waits for a create the SDK finishes late, and removes the VM it made', async ({ abortSignal }) => {
		// Arrange
		const backend = microsandboxBackend()
		const creating = backend.create(specification, abortSignal)
		creating.catch(() => undefined)
		const vm: FakeVm = { name: 'mesh-flow-0123456789ab', kill: vi.fn(() => Promise.resolve()) }

		// Act
		let closed = false
		const closing = backend.close(closeWaitsFor.toAbortSignal()).then(() => {
			closed = true
		})
		// A macrotask, so a close that doesn't wait would have finished by now.
		await sleep(oneMacrotask.to('ms'))
		const closedBeforeTheVmCame = closed
		sdk.state.resolveCreate(vm)
		await closing

		// Assert
		await expect(creating).rejects.toThrow('closed')
		expect(closedBeforeTheVmCame).toBe(false)
		expect(vm.kill).toHaveBeenCalledOnce()
		expect(sdk.remove).toHaveBeenCalledWith(vm.name)
	})

	test('a build aborted while its base image is pulled leaves at once, and removes the VM and the image once they come', async () => {
		// Arrange
		const backend = microsandboxBackend()
		onTestFinished(() => backend.close(closeTimeout.toAbortSignal()))
		const folder = await temporaryDirectory()
		const dockerfile = path.join(folder, 'Dockerfile')
		await writeFile(dockerfile, 'FROM node:26-slim\nRUN true\n')
		const controller = new AbortController()
		const vm: FakeVm = { name: 'mesh-flow-build-0123456789ab', kill: vi.fn(() => Promise.resolve()) }
		const { promise: pulling, resolve: markPulling } = Promise.withResolvers<undefined>()
		const building = backend.buildImage({
			dockerfile,
			context: folder,
			archive: path.join(folder, 'image.tar'),
			baseDigest,
			cpus: 1,
			memoryMb: 512,
			proxy: { socket: '/run/proxy.sock', address: 'http://127.0.0.1:1' },
			log: () => {
				markPulling(undefined)
			},
			abortSignal: controller.signal,
		})
		building.catch(() => undefined)
		await pulling

		// Act
		controller.abort(new Error('Not building any more.'))
		const outcome: unknown = await settlesWithin(building, promptly).catch((error: unknown) => error)
		await sleep(oneMacrotask.to('ms'))
		const removedWhilePulling = sdk.Image.remove.mock.calls.length
		sdk.state.resolveCreate(vm)

		// Assert
		expect(outcome).toMatchObject({ message: 'Not building any more.' })
		expect(removedWhilePulling).toBe(0)
		await vi.waitFor(() => {
			expect(sdk.Image.remove).toHaveBeenCalledWith(`node:26-slim@${baseDigest}`)
		})
		expect(vm.kill).toHaveBeenCalled()
	})

	test('a create after close is refused before the SDK makes a VM', async () => {
		// Arrange
		const backend = microsandboxBackend()
		await backend.close(closeWaitsFor.toAbortSignal())
		const builder = vi.spyOn(sdk.Sandbox, 'builder')

		// Act
		const creating = backend.create(specification, closeWaitsFor.toAbortSignal())

		// Assert
		await expect(creating).rejects.toThrow('closed')
		expect(builder).not.toHaveBeenCalled()
	})

	test('close settles when the SDK never finishes a create, once its signal aborts', async ({ abortSignal }) => {
		// Arrange
		const backend = microsandboxBackend()
		const creating = backend.create(specification, abortSignal)
		creating.catch(() => undefined)

		// Act
		const closing = backend.close(closeTimeout.toAbortSignal())

		// Assert
		await expect(settlesWithin(closing, promptly)).resolves.toBeUndefined()
		await expect(creating).rejects.toThrow('closed')
	})

	test('close settles when the SDK never finishes an import, once its signal aborts', async ({ abortSignal }) => {
		// Arrange
		const backend = microsandboxBackend()
		const importing = backend.importImage('/images/built.tar', builtImageReference('a'.repeat(64)), abortSignal)
		importing.catch(() => undefined)
		await vi.waitFor(() => {
			expect(sdk.Image.load).toHaveBeenCalled()
		})

		// Act
		const closing = backend.close(closeTimeout.toAbortSignal())

		// Assert
		await expect(settlesWithin(closing, promptly)).resolves.toBeUndefined()
		await expect(importing).rejects.toThrow('closed')
	})

	test('refuses to import an image under a name it could pull', async ({ abortSignal }) => {
		// Arrange
		const backend = microsandboxBackend()
		onTestFinished(() => backend.close(closeTimeout.toAbortSignal()))

		// Act
		const importing = backend.importImage('/images/built.tar', 'node:26-slim', abortSignal)

		// Assert
		await expect(importing).rejects.toThrow('Only an image the engine built is imported, not node:26-slim.')
	})

	test('removing an image that is already gone is fine', async ({ abortSignal }) => {
		// Arrange
		const backend = microsandboxBackend()
		onTestFinished(() => backend.close(closeTimeout.toAbortSignal()))

		// Act
		const removing = backend.removeImage(builtImageReference('a'.repeat(64)), abortSignal)

		// Assert
		await expect(removing).resolves.toBeUndefined()
		expect(sdk.Image.remove).toHaveBeenCalledOnce()
	})

	test('stops waiting for an image removal the SDK never finishes, once its signal aborts', async () => {
		// Arrange
		const backend = microsandboxBackend()
		onTestFinished(() => backend.close(closeTimeout.toAbortSignal()))
		sdk.Image.remove.mockImplementationOnce(() => neverSettles())

		// Act
		const removing = backend.removeImage(builtImageReference('d'.repeat(64)), givesUpAfter.toAbortSignal())

		// Assert
		await expect(settlesWithin(removing, promptly)).rejects.toThrow()
	})

	test('loads an image once when several callers import it at the same time', async ({ abortSignal }) => {
		// Arrange
		const backend = microsandboxBackend()
		onTestFinished(() => backend.close(closeTimeout.toAbortSignal()))
		const reference = builtImageReference('b'.repeat(64))
		sdk.Image.load.mockImplementationOnce(() => Promise.resolve())
		vi.spyOn(sdk.Image, 'list').mockImplementation(() => Promise.resolve(sdk.Image.load.mock.calls.length > 0 ? [{ reference }] : []))

		// Act
		await Promise.all(Array.from({ length: callers }, () => backend.importImage('/images/built.tar', reference, abortSignal)))

		// Assert
		expect(sdk.Image.load).toHaveBeenCalledOnce()
	})

	test('removes an image only after an import of it that is still going', async ({ abortSignal }) => {
		// Arrange
		const backend = microsandboxBackend()
		onTestFinished(() => backend.close(closeTimeout.toAbortSignal()))
		const reference = builtImageReference('c'.repeat(64))
		const importing = backend.importImage('/images/built.tar', reference, abortSignal)
		importing.catch(() => undefined)
		await vi.waitFor(() => {
			expect(sdk.Image.load).toHaveBeenCalled()
		})
		const controller = new AbortController()

		// Act
		const removing = backend.removeImage(reference, controller.signal)
		removing.catch(() => undefined)
		// A macrotask, so a removal that doesn't wait would have started by now.
		await sleep(oneMacrotask.to('ms'))
		const removedDuringImport = sdk.Image.remove.mock.calls.length > 0
		controller.abort(new Error('Not waiting any more.'))

		// Assert
		expect(removedDuringImport).toBe(false)
		await expect(removing).rejects.toThrow('Not waiting any more.')
	})

	test('imports an image only after a removal of it that is still going', async ({ abortSignal }) => {
		// Arrange
		const backend = microsandboxBackend()
		onTestFinished(() => backend.close(closeTimeout.toAbortSignal()))
		const reference = builtImageReference('d'.repeat(64))
		sdk.Image.remove.mockImplementationOnce(() => neverSettles())
		const removing = backend.removeImage(reference, abortSignal)
		removing.catch(() => undefined)
		await vi.waitFor(() => {
			expect(sdk.Image.remove).toHaveBeenCalled()
		})
		const controller = new AbortController()

		// Act
		const importing = backend.importImage('/images/built.tar', reference, controller.signal)
		importing.catch(() => undefined)
		// A macrotask, so an import that doesn't wait would have started by now.
		await sleep(oneMacrotask.to('ms'))
		const loadedDuringRemoval = sdk.Image.load.mock.calls.length > 0
		controller.abort(new Error('Not waiting any more.'))

		// Assert
		expect(loadedDuringRemoval).toBe(false)
		await expect(importing).rejects.toThrow('Not waiting any more.')
	})

	test('imports an image only after a removal of it whose caller gave up has finished', async ({ abortSignal }) => {
		// Arrange
		const backend = microsandboxBackend()
		onTestFinished(() => backend.close(closeTimeout.toAbortSignal()))
		const reference = builtImageReference('e'.repeat(64))
		const { promise: removed, resolve: finishRemoval } = Promise.withResolvers<undefined>()
		sdk.Image.remove.mockImplementationOnce(() => removed)
		const controller = new AbortController()
		const removing = backend.removeImage(reference, controller.signal)
		removing.catch(() => undefined)
		await vi.waitFor(() => {
			expect(sdk.Image.remove).toHaveBeenCalled()
		})
		controller.abort(new Error('Not waiting any more.'))
		await expect(removing).rejects.toThrow('Not waiting any more.')

		// Act
		const importing = backend.importImage('/images/built.tar', reference, abortSignal)
		importing.catch(() => undefined)
		// A macrotask, so an import that doesn't wait would have started by now.
		await sleep(oneMacrotask.to('ms'))
		const loadedDuringRemoval = sdk.Image.load.mock.calls.length > 0
		finishRemoval(undefined)

		// Assert
		expect(loadedDuringRemoval).toBe(false)
		await vi.waitFor(() => {
			expect(sdk.Image.load).toHaveBeenCalled()
		})
	})

	test('close waits for an image removal whose caller gave up', async () => {
		// Arrange
		const backend = microsandboxBackend()
		const { promise: removed, resolve: finishRemoval } = Promise.withResolvers<undefined>()
		sdk.Image.remove.mockImplementationOnce(() => removed)
		const controller = new AbortController()
		const removing = backend.removeImage(builtImageReference('f'.repeat(64)), controller.signal)
		removing.catch(() => undefined)
		await vi.waitFor(() => {
			expect(sdk.Image.remove).toHaveBeenCalled()
		})
		controller.abort(new Error('Not waiting any more.'))

		// Act
		let closed = false
		const closing = backend.close(closeWaitsFor.toAbortSignal()).then(() => {
			closed = true
		})
		// A macrotask, so a close that doesn't wait would have settled by now.
		await sleep(oneMacrotask.to('ms'))
		const closedDuringRemoval = closed
		finishRemoval(undefined)

		// Assert
		expect(closedDuringRemoval).toBe(false)
		await expect(settlesWithin(closing, promptly)).resolves.toBeUndefined()
	})
})
