import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { findPackageJSON } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { ConnectorSettings } from '@mesh-flow/engine'
import { resolve } from 'import-meta-resolve'
import { satisfies } from 'semver'
import { z } from 'zod'
import { sharedVersionsFileName } from './shared-versions-file.mts'

/** The subpath of a connector package that exports its views. */
const uiEntry = 'ui'

/** Only our own connectors run code in the page: it can do everything the user can. */
const ownScope = '@mesh-flow/'

/** Where the page loads a connector's views from: `<path>/<package>/ui.mjs`. */
export const connectorViewsPath = '/connector-ui'

/** The file name a connector's views are served under. */
export const viewsFileName = 'ui.mjs'

/** Dependency names to version ranges. */
const Ranges = z.record(z.string(), z.string()).default({})

/** The fields of a connector's package.json that say which copies of the shared packages it was built for. */
const Manifest = z.object({ dependencies: Ranges, peerDependencies: Ranges })

/** Package names to the versions the page was built with. */
const Versions = z.record(z.string(), z.string())

/** A connector's views as the page is told of them: where to load them, or why they stay off. */
export type OfferedViews = { readonly package: string; readonly url: string } | { readonly package: string; readonly problem: string }

/** The views the installed connectors ship. */
export interface ConnectorViews {
	/** The views of each connector that has any. */
	readonly list: (abortSignal: AbortSignal) => Promise<OfferedViews[]>
	/** The built module with the views of the connector `name`, or `undefined` when the page doesn't load them. */
	readonly module: (name: string, abortSignal: AbortSignal) => Promise<string | undefined>
}

/** What {@link connectorViews} looks in. */
export interface ConnectorViewsOptions {
	/** The connectors the user added. */
	readonly connectors: ConnectorSettings
	/** The directory the connectors are installed in, as the engine loads them from where it runs. */
	readonly from: string
	/** The built page, which says which versions of the shared packages it has. */
	readonly assets: string
}

/**
 * The views of the connectors the user added, from each package's `./ui` entry point. They use the
 * page's copy of rooted and zod, so a connector built for another version is left out, and its calls
 * show the generic bar. Looked up on every call, so a connector added since shows up on a reload of the
 * page. One that was updated needs a restart of the UI: `import-meta-resolve` keeps each package.json
 * it read.
 */
export function connectorViews({ connectors, from, assets }: ConnectorViewsOptions): ConnectorViews {
	const parent = pathToFileURL(path.join(from, 'package.json')).href

	const find = async (name: string, abortSignal: AbortSignal): Promise<{ file: string; problem: string | undefined } | undefined> => {
		if (!name.startsWith(ownScope)) return undefined
		const file = fileOf(`${name}/${uiEntry}`, parent)
		if (file === undefined || !existsSync(file)) return undefined
		const versions = Versions.parse(await readJson(path.join(assets, sharedVersionsFileName), abortSignal))
		const { dependencies, peerDependencies } = Manifest.parse(await readJson(manifestOf(file), abortSignal))
		const ranges = { ...dependencies, ...peerDependencies }
		const mismatches = Object.entries(versions).flatMap(([shared, version]) => {
			const range = ranges[shared]
			return range === undefined || satisfies(version, range) ? [] : [`${shared} ${range}, and this UI has ${version}`]
		})
		return { file, problem: mismatches.length === 0 ? undefined : `It needs ${mismatches.join('; ')}.` }
	}

	return {
		async list(abortSignal) {
			const added = await connectors.list(abortSignal)
			const views = await Promise.all(
				added.map(async ({ package: name }): Promise<OfferedViews[]> => {
					const found = await find(name, abortSignal)
					if (found === undefined) return []
					if (found.problem !== undefined) return [{ package: name, problem: found.problem }]
					return [{ package: name, url: `${connectorViewsPath}/${name}/${viewsFileName}` }]
				}),
			)
			return views.flat()
		},
		async module(name, abortSignal) {
			const added = await connectors.list(abortSignal)
			if (!added.some((connector) => connector.package === name)) return undefined
			const found = await find(name, abortSignal)
			if (found === undefined || found.problem !== undefined) return undefined
			return readFile(found.file, { encoding: 'utf8', signal: abortSignal })
		},
	}
}

/** The file `specifier` names as installed for `parent`, or `undefined` when there is none. */
function fileOf(specifier: string, parent: string): string | undefined {
	try {
		return fileURLToPath(resolve(specifier, parent))
	} catch {
		return undefined
	}
}

/** The package.json of the package `file` is in. */
function manifestOf(file: string): string {
	const manifest = findPackageJSON(pathToFileURL(file))
	if (manifest === undefined) throw new Error(`${file} isn't in a package.`)
	return manifest
}

async function readJson(file: string, abortSignal: AbortSignal): Promise<unknown> {
	return JSON.parse(await readFile(file, { encoding: 'utf8', signal: abortSignal }))
}
