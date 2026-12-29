import { describe, expect, test } from 'vitest'
import { dockerfile } from '../src/app/dockerfile.mts'

describe('dockerfile', () => {
	test("takes the Dockerfile's folder as its build context, with the default resources", () => {
		// Arrange
		const options = { path: './sandbox/Dockerfile' }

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

	test('takes a context and resources of its own', () => {
		// Arrange
		const options = { path: './sandbox/../sandbox/Dockerfile', context: './', cpus: 4, memoryMb: 4096 }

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
		const outside = [{ path: './../Dockerfile' }, { path: './Dockerfile', context: './sandbox/../..' }]

		// Act
		const refusals = outside.map((options) => () => dockerfile(options))

		// Assert
		for (const refusal of refusals) expect(refusal).toThrow(/has to be in the app's folder/)
	})

	test("refuses a path that doesn't start with ./, also an absolute, home or Windows one", () => {
		// Arrange
		const unmarked = [
			{ path: 'Dockerfile' },
			{ path: '' },
			{ path: '/srv/Dockerfile' },
			{ path: '~/Dockerfile' },
			{ path: '../Dockerfile' },
			{ path: 'C:\\app\\Dockerfile' },
			{ path: './Dockerfile', context: 'sandbox' },
		]

		// Act
		const refusals = unmarked.map((options) => () => dockerfile(options))

		// Assert
		for (const refusal of refusals) expect(refusal).toThrow(/starts with \.\/, as a path relative to the app's folder/)
	})

	test('refuses a backslash between folders, also on Windows', () => {
		// Arrange
		const options = { path: './sandbox\\Dockerfile' }

		// Act
		const making = () => dockerfile(options)

		// Assert
		expect(making).toThrow("dockerfile's path has / between folders, also on Windows: ./sandbox\\Dockerfile")
	})
})
