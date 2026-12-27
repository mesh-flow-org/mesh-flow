import { duration } from '@mesh-flow/duration'
import type { SandboxOpts } from 'e2b'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { SandboxSpecification } from '../../src/sandbox-specification.mts'

const sdk = vi.hoisted(() => {
	const kill = vi.fn((_options: Pick<SandboxOpts, 'signal'>) => Promise.resolve())
	const create = vi.fn(
		(_template: string, options: SandboxOpts) =>
			new Promise((resolve, reject) => {
				if (options.signal?.aborted === true) reject(new Error('aborted'))
				options.signal?.addEventListener('abort', () => {
					reject(new Error('aborted'))
				})
				resolve({ sandboxId: 'e2b-sandbox-1', kill })
			}),
	)
	return { kill, create }
})

vi.mock('e2b', () => ({
	ALL_TRAFFIC: '0.0.0.0/0',
	CommandExitError: class CommandExitError extends Error {},
	Sandbox: { create: sdk.create },
}))

const { e2bBackend } = await import('../../src/e2b/e2b.backend.mts')

const specification: SandboxSpecification = { image: 'node:26-slim', cpus: 1, memoryMb: 512 }

describe('E2B backend, on a fake SDK', () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	test('close kills the sandboxes it still runs', async () => {
		// Arrange
		const backend = e2bBackend({ apiKey: 'e2b_test', templates: { 'node:26-slim': 'node-26' } })
		await backend.create(specification, duration.of('1s').toAbortSignal())

		// Act
		await backend.close(duration.of('1s').toAbortSignal())

		// Assert
		expect(sdk.kill).toHaveBeenCalledOnce()
	})

	test("passes the caller's abort signal on to E2B's create", async () => {
		// Arrange
		const backend = e2bBackend({ apiKey: 'e2b_test', templates: { 'node:26-slim': 'node-26' } })
		const controller = new AbortController()
		controller.abort()

		// Act
		const creating = backend.create(specification, controller.signal)

		// Assert
		await expect(creating).rejects.toThrow()
		const [template, options] = sdk.create.mock.calls[0] ?? []
		expect(template).toBe('node-26')
		expect(options?.signal).toBeInstanceOf(AbortSignal)
	})

	test('refuses an image without a template, before calling E2B', async () => {
		// Arrange
		const backend = e2bBackend({ apiKey: 'e2b_test', templates: {} })

		// Act
		const creating = backend.create(specification, duration.of('1s').toAbortSignal())

		// Assert
		await expect(creating).rejects.toThrow("No E2B template is configured for the image 'node:26-slim'.")
		expect(sdk.create).not.toHaveBeenCalled()
	})
})
