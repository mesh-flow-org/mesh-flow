import { fileURLToPath } from 'node:url'
import { toPrompt } from '../render/to-prompt.mts'

/** Marks a {@link Mount}, so the compiler can refuse one put in a prompt without `.path` or `.content`. */
export const mountMarker: unique symbol = Symbol.for('mesh-flow.mount')

/**
 * A file or folder of the app's repository, packed with the app and read only in the sandbox. Made
 * by {@link mount}, or by importing a Markdown file ({@link MountedFile}).
 *
 * In a prompt it goes in by `.path`: the mount itself doesn't render, so every use says whether it
 * means the path or the content.
 */
export interface Mount {
	readonly kind: 'file' | 'folder'
	/**
	 * Where it is in the sandbox, absolute. A folder's ends in `/`. The path holds a hash of the
	 * content, so a loop that names it starts over when the content changes.
	 */
	readonly path: string
	readonly [mountMarker]: true
}

/** An imported Markdown file: mounted like any other, and its text at hand in code. */
export interface MountedFile extends Mount {
	readonly kind: 'file'
	/** The text, with its relative links pointing at their mounts in the sandbox. */
	readonly content: string
}

/** What the build writes into a `mount` call: where the copy is, and for an imported file its text. */
export interface BuiltMount {
	readonly kind: 'file' | 'folder'
	/** The packed copy, next to the built entry file. */
	readonly location: URL
	/** An imported file's text, with each relative link as the URL of its packed copy. */
	readonly content?: readonly (string | URL)[]
}

/**
 * Mounts a file or folder of the app's repository in the sandbox, read only. The path is relative
 * to the file that calls `mount`, and has to be a string literal: `mesh-flow build` finds every
 * mount, packs it with the app, and fails on a path outside the app, one git ignores, or one that
 * isn't there. Ignored files inside a mounted folder are left out.
 *
 * ```ts
 * import { mount } from '@mesh-flow/core'
 * import guide from './prompts/guide.md'
 *
 * const schemas = mount('../schemas')
 *
 * await developer.loop`
 * 	${guide.content}
 * 	The schemas are in ${schemas.path}.
 * `
 * ```
 *
 * For a copy the agent may change, use `workspace.copy`.
 *
 * @throws When the app wasn't built by `mesh-flow build`, which is what resolves the path.
 */
export const mount: (relative: string) => Mount = builtMount

/** {@link mount} as the build calls it, with what it packed. */
export function builtMount(relative: string, built?: BuiltMount): Mount | MountedFile {
	if (built === undefined) {
		throw new Error(`mount('${relative}') is resolved when the app is built: run it with mesh-flow build, dev or deploy.`)
	}
	const path = fileURLToPath(built.location)
	const refuse = () => {
		throw new Error(`A mount goes in a prompt by its .path, or by .content for an imported file: ${path}`)
	}
	const shared = { path, [mountMarker]: true as const, [toPrompt]: refuse }
	if (built.content === undefined) return Object.freeze({ kind: built.kind, ...shared })
	// A URL's pathname is the absolute path, already encoded the way a Markdown link wants it.
	const content = built.content.map((part) => (typeof part === 'string' ? part : part.pathname)).join('')
	return Object.freeze({ kind: 'file' as const, content, ...shared })
}

/** Whether `value` is a {@link Mount}. */
export function isMount(value: unknown): value is Mount {
	return typeof value === 'object' && value !== null && mountMarker in value
}
