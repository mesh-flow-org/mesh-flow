import { describe, expect, test } from 'vitest'
import { builtImageReference, isBuiltImage } from '../src/built-image.mts'

const hash = 'a'.repeat(64)

describe('builtImageReference', () => {
	test('names a built image by its hash, apart from images on a registry', () => {
		// Act
		const reference = builtImageReference(hash)

		// Assert
		expect(reference).toBe(`localhost/mesh-flow-sandbox:${hash}`)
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

describe('isBuiltImage', () => {
	test('tells a built image from an image on a registry', () => {
		// Arrange
		const references = [
			builtImageReference(hash),
			'node:26-slim',
			'localhost/mesh-flow-sandbox:latest',
			`${builtImageReference(hash)}:more`,
		]

		// Act
		const built = references.map(isBuiltImage)

		// Assert
		expect(built).toEqual([true, false, false, false])
	})
})
