import { describe, expect, test } from 'vitest'
import { dockerPatternMatcher, patternStart } from '../src/docker-pattern.mts'

describe('dockerPatternMatcher', () => {
	test.each([
		{ pattern: '*.md', matching: ['README.md', '.md'], other: ['docs/README.md', 'README.MD'] },
		{ pattern: 'a?c', matching: ['abc', 'a.c'], other: ['ac', 'a/c'] },
		{ pattern: 'app/(group)/*.tsx', matching: ['app/(group)/page.tsx'], other: ['app/group/page.tsx'] },
		{ pattern: 'c++', matching: ['c++'], other: ['c', 'cc'] },
		{ pattern: 'a|b{1}$^', matching: ['a|b{1}$^'], other: ['a', 'b'] },
		{ pattern: 'my-app', matching: ['my-app'], other: ['myapp'] },
		{ pattern: '[a-c].ts', matching: ['a.ts', 'c.ts'], other: ['d.ts', '-.ts', '[a-c].ts'] },
		{ pattern: '[^a]b', matching: ['cb'], other: ['ab', '/b'] },
		{ pattern: String.raw`[a\-c]`, matching: ['a', '-', 'c'], other: ['b'] },
		{ pattern: String.raw`\*.md`, matching: ['*.md'], other: ['a.md'] },
		{ pattern: '**', matching: ['a', 'a/b'], other: [] },
		{ pattern: 'src/**', matching: ['src/a', 'src/a/b'], other: ['src', 'other/a'] },
		{ pattern: '**/dist', matching: ['dist', 'a/dist', 'a/b/dist'], other: ['adist'] },
		{ pattern: 'a/**/b', matching: ['a/b', 'a/c/d/b'], other: ['ab'] },
		{ pattern: '😀?', matching: ['😀😀'], other: ['😀'] },
	])('matches $pattern as Docker does', ({ pattern, matching, other }) => {
		// Arrange
		const matches = dockerPatternMatcher(pattern)

		// Act
		const matched = [...matching, ...other].filter((relative) => matches?.(relative))

		// Assert
		expect(matched).toEqual(matching)
	})

	test('reads several ** in a row as one, so a deep path that does not match is not slow', () => {
		// Arrange
		const matches = dockerPatternMatcher(`${'**/'.repeat(12)}b`)

		// Act
		const deep = matches?.(`${'a/'.repeat(60)}c`)
		const named = matches?.('a/a/b')

		// Assert
		expect([deep, named]).toEqual([false, true])
	})

	test('takes no class that is empty, open, out of order or has a loose dash, and no escape of nothing', () => {
		// Arrange
		const patterns = ['[a', '[]', 'a[^]', '[z-a]', '[a-]', '[-a]', '[^-a]', 'a\\']

		// Act
		const matchers = patterns.map(dockerPatternMatcher)

		// Assert
		expect(new Set(matchers)).toEqual(new Set([undefined]))
	})
})

describe('patternStart', () => {
	test('is the folders before the first wildcard, class or escape', () => {
		// Arrange
		const patterns = ['src/app/*.ts', 'src/[id]/page', String.raw`a/\*b`, '*.md', 'docs/README.md']

		// Act
		const starts = patterns.map(patternStart)

		// Assert
		expect(starts).toEqual(['src/app', 'src', 'a', '', 'docs/README.md'])
	})
})
