import { z } from 'zod'

/** A heading of a Markdown file, and what a search says about the lines below it. */
export const IndexedHeading = z.object({
	/** The heading's own line, from 1. */
	line: z.int().positive(),
	/** The headings the lines after it fall under, itself last, such as `# Guide > ## Setup`. */
	path: z.string(),
})
export type IndexedHeading = z.infer<typeof IndexedHeading>

/**
 * The headings of a mount's Markdown files, which the build writes next to the mount, so a search in
 * the sandbox doesn't have to parse them. Files without a heading aren't in it.
 */
export const HeadingIndex = z.array(
	z.object({
		/** The file's path in the mounted folder, POSIX. Empty for a mounted file. */
		file: z.string(),
		/** In the order of their lines. */
		headings: z.array(IndexedHeading),
	}),
)
export type HeadingIndex = z.infer<typeof HeadingIndex>
