import { describe, expect, test } from 'vitest'
import { dockerSavesOci } from '../src/cli-image-builder.mts'

describe('dockerSavesOci', () => {
	test('takes Docker 25 and newer, whose save writes an OCI image layout, and nothing older', () => {
		// Arrange
		const versions = ['29.10.2\n', '25.0.0', '24.0.7', 'not a version']

		// Act
		const taken = versions.map(dockerSavesOci)

		// Assert
		expect(taken).toEqual([true, true, false, false])
	})
})
