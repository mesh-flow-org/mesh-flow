import { describe, expect, test } from 'vitest'
import { connectorSite, definedSites } from '../src/gateway/connector-site.mts'

/** Declares the site of the client ID test again, without its client ID. */
function declareWithoutClientId() {
	return connectorSite('forge', 'https://forge.example.com')
}

describe('connectorSite', () => {
	test('lists each declared site once, in one way of writing it, for the engine to ask its settings', () => {
		// Arrange
		connectorSite('gitlab', 'https://gitlab.example.com')
		connectorSite('gitlab', 'https://GitLab.Example.com/')
		connectorSite('gitlab', 'https://example.com/gitlab')
		connectorSite('atlassian', 'https://example.atlassian.net')

		// Act
		const sites = definedSites()

		// Assert
		expect(sites).toEqual([
			{ connector: 'atlassian', url: 'https://example.atlassian.net' },
			{ connector: 'gitlab', url: 'https://example.com/gitlab' },
			{ connector: 'gitlab', url: 'https://gitlab.example.com' },
		])
	})

	test.for([
		['not a URL', 'gitlab.example.com', "isn't an http(s) URL"],
		['another scheme', 'ssh://gitlab.example.com', "isn't an http(s) URL"],
		['a password', 'https://user:secret@gitlab.example.com', 'no user or password'],
		['a query', 'https://gitlab.example.com/?group=team', 'a query or a fragment'],
	] as const)('turns down a URL with %s', ([, url, message]) => {
		// Act
		const declare = () => connectorSite('gitlab', url)

		// Assert
		expect(declare).toThrow(message)
	})

	test('keeps the client ID a site signs in with, and turns down the site with another one', () => {
		// Arrange
		const site = connectorSite('forge', 'https://forge.example.com', { clientId: 'team-app' })

		// Act
		const again = connectorSite('forge', 'https://forge.example.com/', { clientId: 'team-app' })
		const other = declareWithoutClientId

		// Assert
		expect(site).toEqual({ connector: 'forge', url: 'https://forge.example.com', clientId: 'team-app' })
		expect(again).toEqual(site)
		expect(other).toThrow('with client ID team-app and with no client ID')
	})
})
