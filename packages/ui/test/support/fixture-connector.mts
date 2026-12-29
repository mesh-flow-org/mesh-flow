import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { connectorSettingsFileName, openConnectorSettings } from '@mesh-flow/engine'
import { temporaryDirectory } from '@mesh-flow/test-support'
import { z } from 'zod'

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

/** The parts of a connector's package.json that say what its views need. */
const Manifest = z.object({ name: z.string(), peerDependencies: z.record(z.string(), z.string()) })

/**
 * The connector in `packages/<folder>` with its views as `pnpm build` makes them. Read from there and
 * not depended on, since the connector depends on this package.
 */
export async function builtConnector(folder: string): Promise<FixtureConnector> {
	const root = new URL(`../../../${folder}/`, import.meta.url)
	const { name, peerDependencies } = Manifest.parse(JSON.parse(await readFile(new URL('package.json', root), 'utf8')))
	const ui = await readFile(new URL('dist/ui.mjs', root), 'utf8').catch((error: unknown) => {
		throw new Error(`Build ${name} first: pnpm --filter ${name} build`, { cause: error })
	})
	return { name, ui, peerDependencies }
}
