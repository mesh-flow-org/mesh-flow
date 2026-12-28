import { describe, expect, test } from 'vitest'
import { initialsOf } from '../src/ui/initials.mts'

describe('initialsOf', () => {
	test.each([
		{ name: 'Ada', initials: 'A' },
		{ name: 'Ada de Vermeer', initials: 'AV' },
		{ name: '  ada  vermeer ', initials: 'AV' },
		{ name: '', initials: '' },
	])('makes "$name" "$initials"', ({ name, initials }) => {
		// Act
		const made = initialsOf(name)

		// Assert
		expect(made).toBe(initials)
	})
})
