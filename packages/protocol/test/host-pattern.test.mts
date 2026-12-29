import { describe, expect, test } from 'vitest'
import { hostPatternProblem, matchableHost, matchesHostPattern } from '../src/host-pattern.mts'

describe('matchesHostPattern', () => {
	test('matches a host itself, or each subdomain for a *. pattern, but not the domain itself', () => {
		// Arrange
		const cases = [
			['deb.debian.org', 'deb.debian.org'],
			['deb.debian.org', 'security.debian.org'],
			['*.example.org', 'a.example.org'],
			['*.example.org', 'a.b.example.org'],
			['*.example.org', 'example.org'],
			['*.example.org', 'badexample.org'],
		] as const

		// Act
		const matches = cases.map(([pattern, host]) => matchesHostPattern(pattern, host))

		// Assert
		expect(matches).toEqual([true, false, true, true, false, false])
	})
})

describe('matchableHost', () => {
	test('lower-cases a name and drops its trailing dot, and takes no address or odd bytes', () => {
		// Arrange
		const hosts = ['DEB.debian.org.', '10.0.0.1', '::1', 'evil.com\0.example.org', 'evil.com .example.org', '']

		// Act
		const matchable = hosts.map((host) => matchableHost(host))

		// Assert
		expect(matchable).toEqual(['deb.debian.org', undefined, undefined, undefined, undefined, undefined])
	})
})

describe('hostPatternProblem', () => {
	test('takes host names and *. patterns, and refuses addresses and top-level wildcards', () => {
		// Arrange
		const patterns = [
			'deb.debian.org',
			'*.example.org',
			'localhost',
			'10.0.0.1',
			'1.2.3.0x4',
			'*.org',
			'Example.org',
			`a${'.'.repeat(20_000)}`,
		]

		// Act
		const taken = patterns.map((pattern) => hostPatternProblem(pattern) === undefined)

		// Assert
		expect(taken).toEqual([true, true, true, false, false, false, false, false])
	})

	test('says how to write a pattern in upper case or with a trailing dot', () => {
		// Arrange
		const patterns = ['Example.org', 'example.org.', '*.Example.org', 'Example.org.']

		// Act
		const problems = patterns.map((pattern) => hostPatternProblem(pattern))

		// Assert
		expect(problems).toEqual([
			'"Example.org" is in upper case: write it as example.org.',
			'"example.org." ends in a dot: write it as example.org.',
			'"*.Example.org" is in upper case: write it as *.example.org.',
			'"Example.org." is in upper case: write it as example.org.',
		])
	})
})
