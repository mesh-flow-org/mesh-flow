import { describe, expect, test } from 'vitest'
import { connect } from '../src/connection.mts'

describe('connect', () => {
	test('refuses gitlab.com, which workflows reach with gitlab.public', () => {
		// Act and assert
		expect(() => connect({ url: 'https://GitLab.com/' })).toThrow('Use gitlab.public for https://gitlab.com, not gitlab.connect.')
	})
})
