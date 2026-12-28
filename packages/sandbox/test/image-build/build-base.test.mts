import { test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { buildBase } from '../../src/image-build/build-base.mts'

const digest = `sha256:${'a'.repeat(64)}`

describe('buildBase', () => {
	test('pins a tag to the digest it is given, as a pull of its own', () => {
		// Act
		const base = buildBase('node:26-slim', digest)

		// Assert
		expect(base).toEqual({ image: `node:26-slim@${digest}`, pinnedByBuild: true })
	})

	test('keeps a tag as it is without a digest, and a pinned image as the Dockerfile pins it', () => {
		// Act
		const unpinned = buildBase('node:26-slim', undefined)
		const pinnedInDockerfile = buildBase(`node:26-slim@${digest}`, `sha256:${'b'.repeat(64)}`)

		// Assert
		expect(unpinned).toEqual({ image: 'node:26-slim', pinnedByBuild: false })
		expect(pinnedInDockerfile).toEqual({ image: `node:26-slim@${digest}`, pinnedByBuild: false })
	})
})
