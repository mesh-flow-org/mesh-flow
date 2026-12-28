import { readFile } from 'node:fs/promises'
import { findPackageJSON } from 'node:module'
import type { Plugin } from 'vite'
import { z } from 'zod'

/** The packages the page shares with the views of connectors, so both use one copy. */
export const sharedModules = ['@rooted/components', '@rooted/store', 'zod'] as const

/** The file next to `index.html` that says which version of each shared package the page was built with. */
const versionsFileName = 'shared-modules.json'

/** A shared package's build entry: its name without what a file name can't have. */
const entryOf = (name: string) => `shared-${name.replaceAll(/\W+/g, '-').replace(/^-/, '')}`

/** The build entries that give each shared package a file of its own, next to the page's. */
export const sharedEntries: Readonly<Record<string, string>> = Object.fromEntries(sharedModules.map((name) => [entryOf(name), name]))

async function versionOf(name: string): Promise<string> {
	const file = findPackageJSON(name, import.meta.url)
	if (file === undefined) throw new Error(`${name} isn't installed.`)
	return z.object({ version: z.string() }).parse(JSON.parse(await readFile(file, 'utf8'))).version
}

/**
 * Shares the page's copy of {@link sharedModules} with connector views, which are built apart from
 * it: an import map in `index.html` points their names at the page's own files. It names nothing of
 * a connector, so it's the same for every install, and the server allows it by its hash.
 */
export function shareModules(): Plugin {
	return {
		name: 'mesh-flow:share-modules',
		apply: 'build',
		async generateBundle() {
			const versions = await Promise.all(sharedModules.map(async (name) => [name, await versionOf(name)]))
			this.emitFile({ type: 'asset', fileName: versionsFileName, source: JSON.stringify(Object.fromEntries(versions)) })
		},
		transformIndexHtml: {
			order: 'post',
			handler(_html, { bundle = {} }) {
				const files = new Map(
					Object.values(bundle).flatMap((file) => (file.type === 'chunk' && file.isEntry ? [[file.name, file.fileName]] : [])),
				)
				const imports = Object.fromEntries(
					sharedModules.map((name) => {
						const fileName = files.get(entryOf(name))
						if (fileName === undefined) throw new Error(`The build has no file for ${name}.`)
						return [name, `/${fileName}`]
					}),
				)
				return [{ tag: 'script', attrs: { type: 'importmap' }, children: JSON.stringify({ imports }), injectTo: 'head-prepend' }]
			},
		},
	}
}
