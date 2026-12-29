import { describe, expect, test } from 'vitest'
import { SandboxDescription } from '../src/workflows-description.mts'

describe('SandboxDescription', () => {
	test('refuses a sandbox with both an image and a Dockerfile', () => {
		// Arrange
		const both = {
			image: 'node:26-slim',
			dockerfile: { path: 'Dockerfile', context: '.' },
			cpus: 2,
			memoryMb: 2048,
		}

		// Act
		const parsed = SandboxDescription.safeParse(both)

		// Assert
		expect(parsed.success).toBe(false)
	})
})
