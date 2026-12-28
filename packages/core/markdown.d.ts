/**
 * Types for importing Markdown files in a mesh-flow app. `mesh-flow build` mounts an imported file
 * read only in the sandbox, so its default export is a `MountedFile`: `.path` in the sandbox, the
 * `.content`, and `.search` to find lines in it. Add `"@mesh-flow/core/markdown"` to `types` in the
 * app's `tsconfig.json`.
 */
declare module '*.md' {
	import type { MountedFile } from '@mesh-flow/core'

	const file: MountedFile
	export default file
}
