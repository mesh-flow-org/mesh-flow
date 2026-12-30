import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { PackageRegistry } from '@mesh-flow/core'
import { describe, expect, vi } from 'vitest'
import { configureRegistries, registriesTitle, type RegistriesOptions } from '../src/configure-registries.mts'
import { npmRegistry } from '../src/npm-registry.mts'
import { temporaryDirectory, test } from '@mesh-flow/test-support'

/** A private registry, as a connector's would be. */
const privateRegistry: PackageRegistry = {
	connector: 'cloud',
	name: 'cloud packages',
	host: 'packages.example.com',
	paths: ['/npm/packages/'],
	urls: { npm: 'https://packages.example.com/npm/packages/' },
	settings: { repository: 'packages' },
}

/** A home folder of the test's own, where the user-level `.npmrc` goes. */
async function temporaryHome(): Promise<string> {
	const home = await temporaryDirectory()
	vi.stubEnv('HOME', home)
	vi.stubEnv('USERPROFILE', home)
	vi.stubEnv('npm_config_userconfig', undefined)
	vi.stubEnv('NPM_CONFIG_USERCONFIG', undefined)
	return home
}

describe('configureRegistries', () => {
	test('writes a user-level .npmrc with the default registry and one for each scope', async ({ abortSignal }) => {
		// Arrange
		const home = await temporaryHome()
		await writeFile(path.join(home, '.npmrc'), 'registry=https://elsewhere.example.com/\n')

		// Act
		const file = await configureRegistries({ default: npmRegistry, scopes: { '@example': privateRegistry } }, { abortSignal })

		// Assert
		expect(file).toBe(path.join(home, '.npmrc'))
		expect(await readFile(file, 'utf8')).toBe(
			['registry=https://registry.npmjs.org/', '@example:registry=https://packages.example.com/npm/packages/', ''].join('\n'),
		)
	})

	test('writes the .npmrc that npm_config_userconfig names', async ({ abortSignal }) => {
		// Arrange
		await temporaryHome()
		const userConfig = path.join(await temporaryDirectory(), 'npmrc')
		vi.stubEnv('npm_config_userconfig', userConfig)

		// Act
		const file = await configureRegistries({ default: privateRegistry }, { abortSignal })

		// Assert
		expect(file).toBe(userConfig)
		expect(await readFile(file, 'utf8')).toBe('registry=https://packages.example.com/npm/packages/\n')
	})

	test.for<[what: string, options: RegistriesOptions, message: string]>([
		[
			'a registry without an npm URL',
			{ default: { ...npmRegistry, name: 'nuget only', urls: { nuget: 'https://registry.npmjs.org/v3/index.json' } } },
			'nuget only has no npm URL',
		],
		['a scope that is no scope', { scopes: { example: privateRegistry } }, 'Use an npm scope'],
	])('refuses %s, and writes nothing', async ([_what, options, message], { abortSignal }) => {
		// Arrange
		const home = await temporaryHome()

		// Act
		const configuring = configureRegistries(options, { abortSignal })

		// Assert
		await expect(configuring).rejects.toThrow(message)
		await expect(readFile(path.join(home, '.npmrc'))).rejects.toThrow()
	})

	test("stops with the stop's reason, and writes nothing, when the run stopped", async () => {
		// Arrange
		const home = await temporaryHome()
		const controller = new AbortController()
		controller.abort(new Error('The run stopped.'))

		// Act
		const configuring = configureRegistries({ default: npmRegistry }, { abortSignal: controller.signal })

		// Assert
		await expect(configuring).rejects.toThrow('The run stopped.')
		await expect(readFile(path.join(home, '.npmrc'))).rejects.toThrow()
	})
})

describe('registriesTitle', () => {
	test.each([
		[
			'the default and a scope',
			{
				default: { name: npmRegistry.name, url: 'https://registry.npmjs.org/' },
				scopes: [{ scope: '@example', name: privateRegistry.name, url: 'https://packages.example.com/npm/packages/' }],
			},
			'npm, cloud packages for @example',
		],
		[
			'a scope only',
			{ scopes: [{ scope: '@example', name: privateRegistry.name, url: 'https://packages.example.com/npm/packages/' }] },
			'cloud packages for @example',
		],
		['no registry', { scopes: [] }, "npm's default registry"],
	])('titles a call that sets %s by the registries it set', (_what, input, expected) => {
		// Act
		const title = registriesTitle(input)

		// Assert
		expect(title).toBe(expected)
	})
})
