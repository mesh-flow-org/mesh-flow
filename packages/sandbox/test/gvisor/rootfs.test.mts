import { describe, expect, test } from 'vitest'
import { imageDirectory } from '../../src/gvisor/rootfs.mts'

describe('imageDirectory', () => {
	test('gives images that sanitise to the same name their own directory', () => {
		// Act
		const tagged = imageDirectory('/images', 'node:26-slim')
		const underscored = imageDirectory('/images', 'node_22-slim')

		// Assert
		expect(tagged).not.toBe(underscored)
	})
})
