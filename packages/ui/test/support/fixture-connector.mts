import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { connectorSettingsFileName, openConnectorSettings } from '@mesh-flow/engine'
import { temporaryDirectory } from '@mesh-flow/test-support'

/** A connector package a test installs. */
export interface FixtureConnector {
	/** Its package name, such as `@mesh-flow/dice`. */
	readonly name: string
	/** Its built `./ui` entry point, as the browser gets it. Without it the package has none. */
	readonly ui?: string
	readonly peerDependencies?: Readonly<Record<string, string>>
}

/** Installs `connectors` in a fresh directory and adds them to `home`. Gives the directory. */
export async function installConnectors(home: string, connectors: readonly FixtureConnector[]): Promise<string> {
	const from = await temporaryDirectory()
	const settings = openConnectorSettings(path.join(home, connectorSettingsFileName))
	for (const { name, ui, peerDependencies = {} } of connectors) {
		const folder = path.join(from, 'node_modules', name)
		await mkdir(folder, { recursive: true })
		await writeFile(
			path.join(folder, 'package.json'),
			JSON.stringify({
				name,
				type: 'module',
				exports: { './host': './host.mjs', ...(ui === undefined ? {} : { './ui': { import: './ui.mjs' } }) },
				peerDependencies,
			}),
		)
		if (ui !== undefined) await writeFile(path.join(folder, 'ui.mjs'), ui)
		await settings.add(name, duration.of('10s').toAbortSignal())
	}
	return from
}
