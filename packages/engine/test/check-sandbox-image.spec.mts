import type { SandboxBackend, SandboxSpecification } from '@mesh-flow/sandbox'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { checkSandboxImage } from '../src/app/check-sandbox-image.mts'
import { hostBackend, hostSandboxLayout } from './support/host-backend.mts'

/** What every check here creates its sandbox with. */
const specification: SandboxSpecification = { image: 'host', cpus: 1, memoryMb: 512 }

describe('checkSandboxImage', () => {
	test('rejects when cut short, rather than blaming the image', async ({ abortSignal }) => {
		// Arrange
		const backend = hostBackend(await temporaryDirectory())
		const controller = new AbortController()
		const cutShort: SandboxBackend = {
			...backend,
			create: async (requested, createAbortSignal) => {
				const sandbox = await backend.create(requested, createAbortSignal)
				return {
					...sandbox,
					exec: () => {
						controller.abort(new Error('Shutting down.'))
						return Promise.reject(new Error('The command was killed.'))
					},
				}
			},
		}

		// Act
		const checking = checkSandboxImage(cutShort, specification, hostSandboxLayout, AbortSignal.any([abortSignal, controller.signal]))

		// Assert
		await expect(checking).rejects.toThrow('Shutting down.')
	})

	test("refuses an image whose user can't write where the engine puts the app", async ({ abortSignal }) => {
		// Arrange
		const backend = hostBackend(await temporaryDirectory())
		const readOnlyApp: SandboxBackend = {
			...backend,
			create: async (requested, createAbortSignal) => {
				const sandbox = await backend.create(requested, createAbortSignal)
				return {
					...sandbox,
					exec: (command) =>
						command[1] === '--version'
							? Promise.resolve({ exitCode: 0, stdout: 'v26.15.1\n', stderr: '' })
							: Promise.resolve({ exitCode: 1, stdout: '', stderr: 'mkdir: Permission denied' }),
				}
			},
		}

		// Act
		const problem = await checkSandboxImage(readOnlyApp, specification, hostSandboxLayout, abortSignal)

		// Assert
		expect(problem).toBe(
			"The sandbox image's user can't write /sandbox/app and /sandbox/mailbox, where the engine puts the app: the base image or a USER line set that user, so end the Dockerfile with USER root.",
		)
	})

	test('passes an image with Node.js 26 whose user can write where the engine puts the app', async ({ abortSignal }) => {
		// Arrange
		const backend = hostBackend(await temporaryDirectory())

		// Act
		const problem = await checkSandboxImage(backend, specification, hostSandboxLayout, abortSignal)

		// Assert
		expect(problem).toBeUndefined()
	})
})
