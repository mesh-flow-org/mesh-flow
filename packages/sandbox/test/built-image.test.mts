import { test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { builtImageIn, builtImageReference, isBuiltImage } from '../src/built-image.mts'

const tag = 'a'.repeat(64)

describe('builtImageReference', () => {
	test('names a built image by its tag, apart from images on a registry', () => {
		// Act
		const reference = builtImageReference(tag)

		// Assert
		expect(reference).toBe(`localhost/mesh-flow-sandbox:${tag}`)
	})

	test('refuses a tag that is not hex', () => {
		// Arrange
		const notHex = 'latest'

		// Act
		const naming = () => builtImageReference(notHex)

		// Assert
		expect(naming).toThrow("A built image's tag is hex, of 16 to 64 digits, not latest.")
	})
})

describe('isBuiltImage', () => {
	test('tells a built image from an image on a registry', () => {
		// Arrange
		const references = [builtImageReference(tag), 'node:26-slim', 'localhost/mesh-flow-sandbox:latest', `${builtImageReference(tag)}:more`]

		// Act
		const built = references.map(isBuiltImage)

		// Assert
		expect(built).toEqual([true, false, false, false])
	})
})

describe('builtImageIn', () => {
	test('finds a built image in what a tool names it, also with a registry in front, and nothing in a look-alike', () => {
		// Arrange
		const reference = builtImageReference(tag)
		const names = [
			reference,
			`docker.io/${reference}`,
			`evil-${reference}`,
			`evil/localhost/mesh-flow-sandbox-x:${tag}`,
			'localhost/mesh-flow-sandbox:abc',
		]

		// Act
		const found = names.map(builtImageIn)

		// Assert
		expect(found).toEqual([reference, reference, undefined, undefined, undefined])
	})
})
