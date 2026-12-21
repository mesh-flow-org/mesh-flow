import path from 'node:path'
import { MagicString } from 'magic-string'
import type { Plugin } from 'rolldown'
import { gitFiles } from './git-files.mts'
import { importedMarkdown } from './imported-markdown.mts'
import { mountCalls } from './mount-calls.mts'
import { findMountSource, type MountContext } from './mount-source.mts'
import { packedFiles, packedPath, packedUrl, type PackedFile } from './packed-mounts.mts'

/** The plugin, and what it packed once the build is done. */
export interface MountPlugin {
	readonly plugin: Plugin
	/** The files to write into the built app, each path once. */
	files(): readonly PackedFile[]
	/** The folders mounted, so an empty one is there too. */
	folders(): readonly string[]
}

/** The app's own sources: what `mount` calls are looked for in. */
const scriptFile = /\.[cm]?[jt]sx?$/u

const markdownFile = /\.md$/u

/**
 * Resolves the app's mounts while it's bundled: every `mount('...')` of `@mesh-flow/core` in the
 * app's own sources gets what it mounts written in, and an imported Markdown file becomes a module
 * that mounts it. Only files inside `root` and outside `node_modules` count as the app's own.
 */
export function mountPlugin(root: string, abortSignal: AbortSignal): MountPlugin {
	const packed = new Map<string, PackedFile>()
	const folders = new Set<string>()
	let context: Promise<MountContext> | undefined
	const mountContext = () => {
		context ??= gitFiles(root, abortSignal).then((git) => ({ root, git }))
		return context
	}
	const pack = (files: readonly PackedFile[]) => {
		for (const file of files) packed.set(file.to, file)
	}
	const isOwn = (id: string) => {
		const relative = path.relative(root, id)
		return relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative) && !relative.split(path.sep).includes('node_modules')
	}

	const plugin: Plugin = {
		name: 'mesh-flow:mounts',
		async load(id) {
			if (!markdownFile.test(id) || !isOwn(id)) return null
			const markdown = await importedMarkdown(id, await mountContext())
			pack(markdown.files)
			for (const linked of markdown.linked) if (linked.kind === 'folder') folders.add(packedPath(linked.hash, linked.relative))
			return { code: markdown.code, moduleType: 'js' }
		},
		async transform(code, id) {
			if (!scriptFile.test(id) || !isOwn(id) || !code.includes('@mesh-flow/core')) return null
			const calls = mountCalls(code, id)
			if (calls.length === 0) return null
			const source = new MagicString(code)
			for (const call of calls) {
				if (call.specifier === undefined) {
					this.error({ message: `mount takes a string literal, so the build can find what it mounts: ${call.text}`, id, pos: call.start })
				}
				const found = await findMountSource(call.specifier, path.dirname(id), await mountContext())
				pack(packedFiles(found))
				if (found.kind === 'folder') folders.add(packedPath(found.hash, found.relative))
				source.appendLeft(
					call.end,
					`, { kind: ${JSON.stringify(found.kind)}, location: new URL(${JSON.stringify(packedUrl(found))}, import.meta.url) }`,
				)
			}
			return { code: source.toString(), map: source.generateMap({ hires: true, source: id }) }
		},
	}
	return { plugin, files: () => [...packed.values()], folders: () => [...folders] }
}
