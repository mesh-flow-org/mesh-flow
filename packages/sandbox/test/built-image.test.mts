import { describe, expect, test } from 'vitest'
import { builtImageReference, isBuiltImage } from '../src/built-image.mts'

const hash = 'a'.repeat(64)

describe('builtImageReference', () => {
	test('names a built image by its hash, apart from images on a registry', () => {
		// Act
		const reference = builtImageReference(hash)

		// Assert
		expect(reference).toBe(`localhost/mesh-flow-sandbox:${hash}`)
		expect(isBuiltImage(reference)).toBe(true)
		expect(isBuiltImage('node:26-slim')).toBe(false)
		expect(isBuiltImage('localhost/mesh-flow-sandbox:latest')).toBe(false)
	})

	test('refuses a tag that is no hash', () => {
		// Arrange
		const tag = 'latest'

		// Act
		const naming = () => builtImageReference(tag)

		// Assert
		expect(naming).toThrow('A built image is named by a hash in hex, not latest.')
	})
})
