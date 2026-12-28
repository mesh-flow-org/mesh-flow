import { describe, expect, test } from 'vitest'
import { httpsLink } from '../src/ui/https-link.mts'

describe('httpsLink', () => {
	test.each([
		{ url: 'https://example.atlassian.net/browse/PROJ-123', link: 'https://example.atlassian.net/browse/PROJ-123' },
		{ url: 'javascript:alert(1)', link: undefined },
		{ url: 'http://jira.example.com/browse/PROJ-123', link: undefined },
		{ url: 'PROJ-123', link: undefined },
	])('links $url to $link', ({ url, link }) => {
		// Act
		const linked = httpsLink(url)

		// Assert
		expect(linked).toBe(link)
	})
})
