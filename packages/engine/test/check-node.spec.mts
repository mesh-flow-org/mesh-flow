import type { SandboxBackend } from '@mesh-flow/sandbox'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { checkNode } from '../src/app/check-node.mts'
import { hostBackend } from './support/host-backend.mts'

describe('checkNode', () => {
	test('rejects when cut short, rather than blaming the image', async ({ abortSignal }) => {
		// Arrange
		const backend = hostBackend(await temporaryDirectory())
		const controller = new AbortController()
		const cutShort: SandboxBackend = {
			...backend,
			create: async (specification, createAbortSignal) => {
				const sandbox = await backend.create(specification, createAbortSignal)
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
		const checking = checkNode(cutShort, { image: 'host', cpus: 1, memoryMb: 512 }, AbortSignal.any([abortSignal, controller.signal]))

		// Assert
		await expect(checking).rejects.toThrow('Shutting down.')
	})
})
