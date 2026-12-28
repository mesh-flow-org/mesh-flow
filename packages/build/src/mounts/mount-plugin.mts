import { realpathSync } from 'node:fs'
import path from 'node:path'
import { MagicString } from 'magic-string'
import type { Plugin } from 'rolldown'
import { gitFiles } from './git-files.mts'
import { mountHeadingIndex, unreadHeadingsWarnings } from './heading-index.mts'
import { importedMarkdown } from './imported-markdown.mts'
import { mountCalls } from './mount-calls.mts'
import { findMountSource, type MountContext } from './mount-source.mts'
import { packedFiles, packedHeadings, packedLocation, packedPath, type PackedFile } from './packed-mounts.mts'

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

/** What an app can import. A mounted folder may name its Markdown in other ways too. */
const importedMarkdownFile = /\.md$/u

/**
 * Resolves the app's mounts while it's bundled: every `mount('...')` of `@mesh-flow/core` in the
 * app's own sources gets what it mounts written in, and an imported Markdown file becomes a module
 * that mounts it. Only files inside `root` and outside `node_modules` count as the app's own.
 */
export function mountPlugin(directory: string, abortSignal: AbortSignal): MountPlugin {
	// By native real path on both sides, so Windows' short names (`RUNNER~1`) in one don't hide the other.
	const root = nativeRealPath(directory)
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
		const relative = path.relative(root, nativeRealPath(id))
		return relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative) && !relative.split(path.sep).includes('node_modules')
	}

	const plugin: Plugin = {
		name: 'mesh-flow:mounts',
		async load(id) {
			if (!importedMarkdownFile.test(id) || !isOwn(id)) return null
			const markdown = await importedMarkdown(id, await mountContext(), abortSignal)
			pack(markdown.files)
			for (const warning of markdown.warnings) this.warn(warning)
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
				const { index, unread } = await mountHeadingIndex(found, abortSignal)
				for (const warning of unreadHeadingsWarnings(found.relative, unread)) this.warn(warning)
				const headings = packedHeadings(found.hash, index)
				if (headings !== undefined) pack([headings.file])
				const target = JSON.stringify({ kind: found.kind, source: found.relative })
				source.appendLeft(call.end, `, { ...${target}, location: ${packedLocation(found)}, headingsLocation: ${headings?.location} }`)
			}
			return { code: source.toString(), map: source.generateMap({ hires: true, source: id }) }
		},
	}
	return { plugin, files: () => [...packed.values()], folders: () => [...folders] }
}

/** A path's real path as the platform has it, or the path itself when it can't be resolved, such as a virtual module. */
function nativeRealPath(file: string): string {
	try {
		return realpathSync.native(file)
	} catch {
		return file
	}
}
