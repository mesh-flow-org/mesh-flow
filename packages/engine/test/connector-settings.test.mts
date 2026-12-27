import path from 'node:path'
import { describe, expect } from 'vitest'
import { openConnectorSettings } from '../src/connectors/connector-settings.mts'
import { temporaryDirectory, test } from '@mesh-flow/test-support'

describe('openConnectorSettings', () => {
	test('lists what was added, once each, and forgets what was removed', async ({ abortSignal }) => {
		// Arrange
		const settings = openConnectorSettings(path.join(await temporaryDirectory(), 'connectors.json'))

		// Act
		await settings.add('@mesh-flow/github', abortSignal)
		await settings.add('@mesh-flow/github', abortSignal)
		await settings.add('gitlab-tools', abortSignal)
		const removed = await settings.remove('gitlab-tools', abortSignal)
		const removedAgain = await settings.remove('gitlab-tools', abortSignal)

		// Assert
		expect(await settings.list(abortSignal)).toEqual([{ package: '@mesh-flow/github' }])
		expect(removed).toBe(true)
		expect(removedAgain).toBe(false)
	})

	test('makes the home when there is none yet', async ({ abortSignal }) => {
		// Arrange
		const settings = openConnectorSettings(path.join(await temporaryDirectory(), 'home', 'connectors.json'))

		// Act
		await settings.add('@mesh-flow/github', abortSignal)

		// Assert
		expect(await settings.list(abortSignal)).toEqual([{ package: '@mesh-flow/github' }])
	})

	test('refuses what is not a package name', async ({ abortSignal }) => {
		// Arrange
		const settings = openConnectorSettings(path.join(await temporaryDirectory(), 'connectors.json'))

		// Act
		const added = settings.add('../outside', abortSignal)

		// Assert
		await expect(added).rejects.toThrow('npm package name')
		expect(await settings.list(abortSignal)).toEqual([])
	})
})
