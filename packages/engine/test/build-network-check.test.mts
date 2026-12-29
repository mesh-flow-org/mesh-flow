import { describe, expect, test } from 'vitest'
import { buildNetworkCheck } from '../src/app/build-network-check.mts'

/** The port of HTTPS. */
const httpsPort = 443

describe('buildNetworkCheck', () => {
	test('lets a build reach an allowed host', () => {
		// Arrange
		const check = buildNetworkCheck([{ kind: 'allow', hosts: ['*.example.org'] }])

		// Act
		const checked = check('mirror.example.org', httpsPort)

		// Assert
		expect(checked).toEqual({ allowed: true })
	})

	test('refuses a denied host, even where an allow matches it too, and says a deny wins', () => {
		// Arrange
		const check = buildNetworkCheck([
			{ kind: 'deny', hosts: ['legacy.example.org'] },
			{ kind: 'allow', hosts: ['*.example.org'] },
		])

		// Act
		const checked = check('legacy.example.org', httpsPort)

		// Assert
		expect(checked).toEqual({
			allowed: false,
			reason: 'legacy.example.org is denied by the `build.network` of `dockerfile()`, and a deny wins over an allow.',
		})
	})

	test('refuses a host no allow matches, and says how to allow it', () => {
		// Arrange
		const check = buildNetworkCheck([{ kind: 'allow', hosts: ['*.example.org'] }])

		// Act
		const checked = check('Example.com.', httpsPort)

		// Assert
		expect(checked).toEqual({
			allowed: false,
			reason: "example.com isn't allowed by the `build.network` of `dockerfile()`: allow('example.com') lets a build reach it.",
		})
	})

	test('refuses an address, and says to reach the host by name', () => {
		// Arrange
		const check = buildNetworkCheck([{ kind: 'allow', hosts: ['*.example.org'] }])

		// Act
		const checked = check('93.184.215.14', httpsPort)

		// Assert
		expect(checked).toEqual({
			allowed: false,
			reason: "93.184.215.14 isn't a host name, and the `build.network` of `dockerfile()` allows hosts by name: reach it by its name.",
		})
	})

	test('refuses everything without a network', () => {
		// Arrange
		const check = buildNetworkCheck([])

		// Act
		const checked = check('deb.debian.org', httpsPort)

		// Assert
		expect(checked).toEqual({
			allowed: false,
			reason: "the app's `dockerfile()` has `build: { network: [] }`, so a build reaches nothing.",
		})
	})
})
