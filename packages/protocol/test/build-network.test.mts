import { describe, expect, test } from 'vitest'
import { buildNetworkAllows, hostPatternProblem, matchesHostPattern } from '../src/build-network.mts'

describe('matchesHostPattern', () => {
	test('matches a host itself, or each subdomain for a *. pattern, but not the domain itself', () => {
		// Arrange
		const cases = [
			['deb.debian.org', 'deb.debian.org'],
			['deb.debian.org', 'DEB.debian.org.'],
			['deb.debian.org', 'security.debian.org'],
			['*.example.org', 'a.example.org'],
			['*.example.org', 'a.b.example.org'],
			['*.example.org', 'example.org'],
			['*.example.org', 'badexample.org'],
		] as const

		// Act
		const matches = cases.map(([pattern, host]) => matchesHostPattern(pattern, host))

		// Assert
		expect(matches).toEqual([true, true, false, true, true, false, false])
	})
})

describe('buildNetworkAllows', () => {
	test('allows what an allow matches and no deny does, whatever the order', () => {
		// Arrange
		const rules = [
			{ kind: 'deny', hosts: ['legacy.example.org'] },
			{ kind: 'allow', hosts: ['*.example.org'] },
		] as const

		// Act
		const allowed = ['new.example.org', 'legacy.example.org', 'example.com'].map((host) => buildNetworkAllows(rules, host))

		// Assert
		expect(allowed).toEqual([true, false, false])
	})
})

describe('hostPatternProblem', () => {
	test('takes host names and *. patterns, and refuses addresses and top-level wildcards', () => {
		// Arrange
		const patterns = ['deb.debian.org', '*.example.org', 'localhost', '10.0.0.1', '*.org', 'Example.org']

		// Act
		const taken = patterns.map((pattern) => hostPatternProblem(pattern) === undefined)

		// Assert
		expect(taken).toEqual([true, true, true, false, false, false])
	})
})
