import { test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { countedKeys } from '../src/counted-keys.mts'

describe('countedKeys', () => {
	test('holds a key until its last hold is let go, and says which release was the last', () => {
		// Arrange
		const keys = countedKeys()
		const releaseFirst = keys.hold('image')
		const releaseSecond = keys.hold('image')

		// Act
		const firstWasLast = releaseFirst()
		const heldBetween = keys.has('image')
		const secondWasLast = releaseSecond()

		// Assert
		expect([firstWasLast, heldBetween, secondWasLast]).toEqual([false, true, true])
		expect([...keys.keys()]).toEqual([])
	})

	test('lets a hold go only once', () => {
		// Arrange
		const keys = countedKeys()
		const release = keys.hold('image')
		keys.hold('image')

		// Act
		release()
		const again = release()

		// Assert
		expect(again).toBe(false)
		expect(keys.has('image')).toBe(true)
	})
})
