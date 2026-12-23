import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { PackageRegistry } from '@mesh-flow/core'
import { describe, expect, test, vi } from 'vitest'
import { nugetOrg } from '../src/nuget-org.mts'
import { configureSources } from '../src/sources/configure-sources.mts'
import { temporaryDirectory } from './support/temporary-directory.mts'
import { toolContext } from './support/tool-context.mts'

/** A private registry, as a connector's would be, with a name that needs escaping in XML. */
const privateRegistry: PackageRegistry = {
	connector: 'cloud',
	name: 'cloud "packages" & more',
	host: 'packages.example.com',
	paths: ['/nuget/packages/'],
	urls: { nuget: 'https://packages.example.com/nuget/packages/v3/index.json' },
	settings: { repository: 'packages' },
}

/** A home folder of the test's own, where the user-level config goes. */
async function temporaryHome(): Promise<string> {
	const home = await temporaryDirectory()
	vi.stubEnv('HOME', home)
	vi.stubEnv('USERPROFILE', home)
	vi.stubEnv('APPDATA', home)
	return home
}

describe('configureSources', () => {
	test('writes a user-level config that lists the sources, in order, and only them', async () => {
		// Arrange
		await temporaryHome()

		// Act
		const file = await configureSources({ sources: [privateRegistry, nugetOrg] }, toolContext())

		// Assert
		expect(await readFile(file, 'utf8')).toBe(
			[
				'<?xml version="1.0" encoding="utf-8"?>',
				'<configuration>',
				'\t<packageSources>',
				'\t\t<clear/>',
				'\t\t<add key="cloud &quot;packages&quot; &amp; more" value="https://packages.example.com/nuget/packages/v3/index.json" protocolVersion="3"/>',
				'\t\t<add key="nuget.org" value="https://api.nuget.org/v3/index.json" protocolVersion="3"/>',
				'\t</packageSources>',
				'</configuration>',
				'',
			].join('\n'),
		)
	})

	test('replaces the user-level config there was, where the .NET CLI reads it', async () => {
		// Arrange
		const home = await temporaryHome()
		const expected =
			process.platform === 'win32' ? path.join(home, 'NuGet', 'NuGet.Config') : path.join(home, '.nuget', 'NuGet', 'NuGet.Config')
		await mkdir(path.dirname(expected), { recursive: true })
		await writeFile(expected, '<configuration />')

		// Act
		const file = await configureSources({ sources: [nugetOrg] }, toolContext())

		// Assert
		expect(file).toBe(expected)
		expect(await readFile(file, 'utf8')).toContain('https://api.nuget.org/v3/index.json')
	})

	test('refuses a registry without a NuGet URL, and writes nothing', async () => {
		// Arrange
		const home = await temporaryHome()
		const npmOnly: PackageRegistry = {
			name: 'npm only',
			host: 'registry.example.com',
			paths: ['/'],
			urls: { npm: 'https://registry.example.com/' },
		}

		// Act
		const configuring = configureSources({ sources: [nugetOrg, npmOnly] }, toolContext())

		// Assert
		await expect(configuring).rejects.toThrow('npm only has no NuGet URL')
		await expect(readFile(path.join(home, '.nuget', 'NuGet', 'NuGet.Config'))).rejects.toThrow()
	})

	test('copies a config file, with the folders it names relative to itself made absolute', async () => {
		// Arrange
		await temporaryHome()
		const checkout = await temporaryDirectory()
		const configFile = path.join(checkout, '.nuget', 'nuget.config')
		await mkdir(path.dirname(configFile))
		await writeFile(
			configFile,
			[
				'<?xml version="1.0" encoding="utf-8"?>',
				'<configuration>',
				'  <config>',
				'    <add key="globalPackagesFolder" value="../packages" />',
				'    <add key="signatureValidationMode" value="accept" />',
				'  </config>',
				'  <packageSources>',
				'    <clear />',
				'    <add key="local" value="./feed" />',
				'    <add key="shared" value="%SHARED_FEED%" />',
				'    <add key="private" value="https://packages.example.com/nuget/packages/v3/index.json" />',
				'  </packageSources>',
				'  <packageSourceMapping>',
				'    <packageSource key="private"><package pattern="Example.*" /></packageSource>',
				'  </packageSourceMapping>',
				'</configuration>',
			].join('\n'),
		)

		// Act
		const file = await configureSources({ configFile }, toolContext())

		// Assert
		const copied = await readFile(file, 'utf8')
		expect(copied).toContain(`<add key="globalPackagesFolder" value="${path.join(checkout, 'packages')}"/>`)
		expect(copied).toContain('<add key="signatureValidationMode" value="accept"/>')
		expect(copied).toContain(`<add key="local" value="${path.join(checkout, '.nuget', 'feed')}"/>`)
		expect(copied).toContain('<add key="shared" value="%SHARED_FEED%"/>')
		expect(copied).toContain('<add key="private" value="https://packages.example.com/nuget/packages/v3/index.json"/>')
		expect(copied).toContain('<package pattern="Example.*"/>')
	})

	test("stops with the stop's reason, and writes nothing, when the run stopped", async () => {
		// Arrange
		const home = await temporaryHome()
		const controller = new AbortController()
		controller.abort(new Error('The run stopped.'))

		// Act
		const configuring = configureSources({ sources: [nugetOrg] }, { abortSignal: controller.signal })

		// Assert
		await expect(configuring).rejects.toThrow('The run stopped.')
		await expect(readFile(path.join(home, '.nuget', 'NuGet', 'NuGet.Config'))).rejects.toThrow()
	})
})
