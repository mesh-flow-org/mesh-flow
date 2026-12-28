import { mkdir, truncate, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { maxMarkdownBytes, mountHeadingIndex, unreadHeadingsWarnings } from '../src/mounts/heading-index.mts'
import { maxSectionLines } from '../src/mounts/markdown-headings.mts'
import type { MountSource } from '../src/mounts/mount-source.mts'

describe('mountHeadingIndex', () => {
	test('reads the Markdown in a folder, by its path in the mount', async ({ abortSignal }) => {
		// Arrange
		const files = { 'docs/guide.md': '# Guide', 'docs/nested/notes.markdown': '# Notes', 'docs/plain.md': 'Text.', 'docs/a.txt': '# Text' }
		const folder = await sourceOf('docs', files)
		const repository = await sourceOf('.', files)

		// Act
		const found = [await mountHeadingIndex(folder, abortSignal), await mountHeadingIndex(repository, abortSignal)]

		// Assert
		expect(found.map(({ index }) => index.map(({ file }) => file))).toEqual([
			['guide.md', 'nested/notes.markdown'],
			['docs/guide.md', 'docs/nested/notes.markdown'],
		])
	})

	test('names Markdown it cannot read, and reads the rest', async ({ abortSignal }) => {
		// Arrange
		const source = await sourceOf('docs', {
			'docs/guide.md': '# Guide',
			'docs/table.md': '| a |\n'.repeat(maxSectionLines + 1),
			'docs/nested.md': '>'.repeat(100),
			'docs/large.md': '',
		})
		await truncate(absoluteOf(source, 'docs/large.md'), maxMarkdownBytes + 1)

		// Act
		const { index, unread } = await mountHeadingIndex(source, abortSignal)

		// Assert
		expect(index.map(({ file }) => file)).toEqual(['guide.md'])
		expect(unread).toEqual(['table.md', 'nested.md', 'large.md'])
		expect(unreadHeadingsWarnings('docs', unread)[0]).toMatch(/^docs\/table\.md is searched without its headings/u)
	})
})

function absoluteOf(source: MountSource, name: string): string {
	const file = source.files.find(({ relative }) => relative === name)
	if (file === undefined) throw new Error(`${name} isn't in the mount.`)
	return file.absolute
}

/** A mounted folder of a repository that holds `files`, by their path in the repository. */
async function sourceOf(relative: string, files: Record<string, string>): Promise<MountSource> {
	const root = await temporaryDirectory()
	for (const [name, content] of Object.entries(files)) {
		await mkdir(path.dirname(path.join(root, name)), { recursive: true })
		await writeFile(path.join(root, name), content)
	}
	return {
		kind: 'folder',
		relative,
		files: Object.keys(files).map((name) => ({ relative: name, absolute: path.join(root, name) })),
		hash: '0123456789ab',
	}
}
