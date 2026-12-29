import { digestPrefix } from '@mesh-flow/sandbox-image'
import { test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { buildBase } from '../../src/image-build/build-base.mts'

const base = 'node:26-slim'
const digest = `${digestPrefix}${'a'.repeat(64)}`
const otherDigest = `${digestPrefix}${'b'.repeat(64)}`

describe('buildBase', () => {
	test('pins a tag to the digest it is given, as a pull of its own', () => {
		// Act
		const built = buildBase(base, digest)

		// Assert
		expect(built).toEqual({ image: `${base}@${digest}`, pinnedByBuild: true })
	})

	test('keeps a tag as it is without a digest', () => {
		// Act
		const built = buildBase(base, undefined)

		// Assert
		expect(built).toEqual({ image: base, pinnedByBuild: false })
	})

	test('keeps an image as the Dockerfile pins it', () => {
		// Act
		const built = buildBase(`${base}@${digest}`, otherDigest)

		// Assert
		expect(built).toEqual({ image: `${base}@${digest}`, pinnedByBuild: false })
	})
})
