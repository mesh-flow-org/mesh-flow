import { describe, expect, onTestFinished } from 'vitest'
import { test } from '../src/_module/test-support.mts'

/** What the first test saw, which the second checks once the first is over. */
const seen: string[] = []

describe('the abortSignal fixture', () => {
	test('is not aborted while the test and its cleanups run', ({ abortSignal }) => {
		// Arrange
		abortSignal.addEventListener('abort', () => seen.push('aborted'))
		onTestFinished(() => {
			seen.push(`cleanup, aborted: ${String(abortSignal.aborted)}`)
		})

		// Assert
		expect(abortSignal.aborted).toBe(false)
	})

	test('was aborted after the cleanups of the test before', () => {
		// Assert
		expect(seen).toEqual(['cleanup, aborted: false', 'aborted'])
	})
})
