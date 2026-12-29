import { describe, expect, test } from 'vitest'
import { dockerfile } from '../src/app/dockerfile.mts'

describe('dockerfile', () => {
	test("takes the Dockerfile's folder as its build context, with the default resources", () => {
		// Arrange
		const options = { path: 'sandbox/Dockerfile' }

		// Act
		const sandbox = dockerfile(options)

		// Assert
		expect(sandbox).toEqual({
			dockerfile: { path: 'sandbox/Dockerfile', context: 'sandbox' },
			cpus: 2,
			memoryMb: 2048,
			registries: [],
		})
	})

	test('takes a context and resources of its own, as paths with / between folders', () => {
		// Arrange
		const options = { path: './sandbox\\Dockerfile', context: '.', cpus: 4, memoryMb: 4096 }

		// Act
		const sandbox = dockerfile(options)

		// Assert
		expect(sandbox).toEqual({
			dockerfile: { path: 'sandbox/Dockerfile', context: '.' },
			cpus: 4,
			memoryMb: 4096,
			registries: [],
		})
	})

	test("refuses paths outside the app's folder", () => {
		// Arrange
		const outside = [{ path: '../Dockerfile' }, { path: '/srv/Dockerfile' }, { path: 'Dockerfile', context: 'sandbox/../..' }]

		// Act
		const refusals = outside.map((options) => () => dockerfile(options))

		// Assert
		for (const refusal of refusals) expect(refusal).toThrow(/has to be in the app's folder/)
	})

	test('refuses an empty path or context', () => {
		// Arrange
		const empty = [{ path: '' }, { path: 'Dockerfile', context: ' ' }]

		// Act
		const refusals = empty.map((options) => () => dockerfile(options))

		// Assert
		for (const refusal of refusals) expect(refusal).toThrow(/is empty: name a path in the app's folder/)
	})
})
