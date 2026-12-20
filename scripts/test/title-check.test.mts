// @vitest-environment node
import { describe, expect, test } from 'vitest'

import { checkTitle, type Commit } from '../commits/title-check.mts'

function commit(message: string): Commit {
	return { sha: '0123456789abcdef', message }
}

describe('checkTitle', () => {
	test('passes a title that matches its only commit', () => {
		// Act
		const result = checkTitle('feat(router): add optional segments', [commit('feat(router): add optional segments')])

		// Assert
		expect(result).toEqual([])
	})

	test('passes a title that ranks higher than its commits', () => {
		// Act
		const result = checkTitle('feat!: rework the store', [commit('fix: off by one'), commit('docs: explain it')])

		// Assert
		expect(result).toEqual([])
	})

	test('fails a title without a bang over a commit with one', () => {
		// Act
		const result = checkTitle('feat(store): new update api', [commit('feat(store)!: drop the old update api')])

		// Assert
		expect(result).toHaveLength(1)
		expect(result[0]).toContain('needs a `!`')
		expect(result[0]).toContain('0123456 feat(store)!: drop the old update api')
	})

	test('fails a title without a bang over a commit with a BREAKING CHANGE footer', () => {
		// Arrange
		const breaking = commit('fix(router): match trailing slashes\n\nBREAKING CHANGE: `/a` no longer matches `/a/`.')

		// Act
		const result = checkTitle('fix(router): match trailing slashes', [breaking])

		// Assert
		expect(result).toHaveLength(1)
		expect(result[0]).toContain('needs a `!`')
	})

	test('accepts the hyphenated BREAKING-CHANGE footer too', () => {
		// Act
		const result = checkTitle('fix: tidy', [commit('fix: tidy\n\nBREAKING-CHANGE: it is gone')])

		// Assert
		expect(result[0]).toContain('needs a `!`')
	})

	test('ignores BREAKING CHANGE when it is not a footer', () => {
		// Act
		const result = checkTitle('docs: commit guide', [commit('docs: commit guide\n\nExplain when to write a BREAKING CHANGE: footer.')])

		// Assert
		expect(result).toEqual([])
	})

	test('fails a docs title over a feat commit and suggests feat', () => {
		// Act
		const result = checkTitle('docs: router guide', [commit('docs: router guide'), commit('feat(router): add href.for')])

		// Assert
		expect(result).toHaveLength(1)
		expect(result[0]).toContain('use `feat`')
		expect(result[0]).toContain('feat(router): add href.for')
		expect(result[0]).not.toContain('docs: router guide')
	})

	test('fails a fix title over a feat commit', () => {
		// Act
		const result = checkTitle('fix: things', [commit('feat: a thing')])

		// Assert
		expect(result[0]).toContain('use `feat`')
	})

	test('passes a chore title over a docs commit', () => {
		// Act
		const result = checkTitle('chore: move files', [commit('docs: update links')])

		// Assert
		expect(result).toEqual([])
	})

	test('passes a docs title over a chore commit', () => {
		// Act
		const result = checkTitle('docs: router guide', [commit('chore: rename a file')])

		// Assert
		expect(result).toEqual([])
	})

	test('fails a docs title over a fix commit', () => {
		// Act
		const result = checkTitle('docs: router guide', [commit('fix(router): broken link')])

		// Assert
		expect(result[0]).toContain('use `fix`')
	})

	test('treats perf the same as fix', () => {
		// Act
		const result = checkTitle('fix: speed up matching', [commit('perf: cache the route table')])

		// Assert
		expect(result).toEqual([])
	})

	test('treats docs, chore, test, ci and revert as the same level', () => {
		// Act
		const result = checkTitle('ci: pipeline', [commit('docs: a'), commit('chore: b'), commit('test: c'), commit('revert: d')])

		// Assert
		expect(result).toEqual([])
	})

	test('suggests the highest type when several commits outrank the title', () => {
		// Act
		const result = checkTitle('chore: misc', [commit('docs: a'), commit('feat: b'), commit('fix: c')])

		// Assert
		expect(result[0]).toContain('use `feat`')
	})

	test('reports a missing bang and a low type separately', () => {
		// Act
		const result = checkTitle('docs: the lot', [commit('feat!: drop node 20')])

		// Assert
		expect(result).toHaveLength(2)
	})

	test('wants the type to rank high enough even when the title has a bang', () => {
		// Act
		const result = checkTitle('docs!: the lot', [commit('feat!: drop node 20')])

		// Assert
		expect(result).toHaveLength(1)
		expect(result[0]).toContain('use `feat`')
	})

	test('ignores commits that are not conventional, like fixups', () => {
		// Act
		const result = checkTitle('chore: tidy', [commit('fixup! feat: add a thing')])

		// Assert
		expect(result).toEqual([])
	})
})
