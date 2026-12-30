import { definedSites } from '@mesh-flow/core'
import { describe, expect, test } from 'vitest'
import { connect } from '../src/connection.mts'
import { gitlabComClientId } from '../src/site.mts'

describe('connect', () => {
	test("declares gitlab.com with mesh-flow's own client ID, so it signs in and is listed before a run needs it", () => {
		// Act
		const { url } = connect({ url: 'https://GitLab.com/' })

		// Assert
		expect(url).toBe('https://gitlab.com')
		expect(definedSites()).toContainEqual({ connector: 'gitlab', url: 'https://gitlab.com', clientId: gitlabComClientId })
	})

	test("refuses a client ID of its own for gitlab.com, which always signs in with mesh-flow's", () => {
		// Act and assert
		expect(() => connect({ url: 'https://gitlab.com', clientId: 'team-app' })).toThrow(
			"https://gitlab.com signs in with mesh-flow's own application",
		)
	})
})
