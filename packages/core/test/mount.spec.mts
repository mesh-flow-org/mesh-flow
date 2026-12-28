import { constants } from 'node:fs'
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, expectTypeOf, onTestFinished, test } from 'vitest'
import { agent } from '../src/agent/agent.mts'
import { succeed } from '../src/exits/succeed.mts'
import { builtMount, mount } from '../src/mount/mount.mts'
import { renderValue } from '../src/render/to-prompt.mts'
import { workspace } from '../src/workspace/workspace.mts'
import { runBody } from './support/run-body.mts'
import { temporaryDirectory } from '@mesh-flow/test-support'

/** Read and enter for everyone, write for nobody: how the engine leaves a mount. */
const readOnly = 0o555

/** Read, write and enter for the owner. */
const ownerAll = 0o755

const helper = agent({ model: 'scripted-model' })
/** Where a built app's mounts are in the sandbox, as a path on this machine. */
const mounts = path.resolve('/mesh-flow/app/mounts')
const schemas = builtMount('./schemas', {
	kind: 'folder',
	source: 'schemas',
	location: pathToFileURL(path.join(mounts, '0123456789ab', 'schemas', '/')),
})

// Only the types are under test: these loops are never started.
const takesPaths = () => helper.loop`Read ${schemas.path}. ${succeed()}`
const refusesTheMount = () =>
	// @ts-expect-error: a mount says whether it means its path or its content
	helper.loop`Read ${schemas}. ${succeed()}`

/** What a workflow does when it runs without the build. */
const mountOutsideABuild = () => mount('./schemas')

describe('mount', () => {
	test('goes in a prompt by its path, not as itself', () => {
		expectTypeOf(takesPaths).returns.resolves.toBeVoid()
		expectTypeOf(refusesTheMount).toBeFunction()
	})

	test('fails outside a built app, where nothing resolved the path', () => {
		// Act
		const mounting = mountOutsideABuild

		// Assert
		expect(mounting).toThrow(/resolved when the app is built/u)
	})

	test('is where the build packed it, a folder with a trailing slash', () => {
		// Assert
		expect(schemas).toMatchObject({ kind: 'folder', path: `${path.join(mounts, '0123456789ab', 'schemas')}${path.sep}` })
	})

	test("gives an imported file's content with its links pointing at their mounts", () => {
		// Arrange
		const linked = pathToFileURL(path.join(mounts, 'ba9876543210', 'my schemas', '/'))

		// Act
		const guide = builtMount('./guide.md', {
			kind: 'file',
			source: 'guide.md',
			location: pathToFileURL(path.join(mounts, '0123456789ab', 'guide.md')),
			content: ['See [schemas](', linked, '#tables).'],
		})

		// Assert
		expect(guide).toMatchObject({ kind: 'file', content: `See [schemas](${linked.pathname}#tables).` })
		expect(linked.pathname).toMatch(/\/mounts\/ba9876543210\/my%20schemas\/$/u)
	})

	test('refuses to render bare, when the compiler was talked out of it', async () => {
		// Act
		const rendered = renderValue(schemas)

		// Assert
		await expect(rendered).rejects.toThrow(/by its \.path or \.search, or by \.content/u)
	})
})

describe('workspace.copy', () => {
	test('copies a read-only mount into the workspace, where the agent may change it', async () => {
		// Arrange
		const folder = await readOnlyFolder({ 'table.json': '{}', 'nested/view.json': '{}' })
		const mounted = builtMount('./schemas', { kind: 'folder', source: 'schemas', location: pathToFileURL(`${folder}/`) })
		const target = workspace.folder('schemas')

		// Act
		const run = await runBody(async () => {
			const copy = await workspace.copy(mounted, target, new AbortController().signal)
			await workspace.file('schemas/nested/view.json').write('{ "changed": true }')
			return copy
		})

		// Assert
		expect(await run.result).toBe(target)
		const copied = path.join(run.workspace, 'schemas')
		expect(await readFile(path.join(copied, 'nested', 'view.json'), 'utf8')).toBe('{ "changed": true }')
		expect(((await stat(path.join(copied, 'table.json'))).mode & constants.S_IWUSR) !== 0).toBe(true)
		expect(await readFile(path.join(folder, 'nested', 'view.json'), 'utf8')).toBe('{}')
	})

	test('refuses to copy a folder to a file', async () => {
		// Act
		const run = await runBody(() => workspace.copy(schemas, workspace.file('schemas.json'), new AbortController().signal))

		// Assert
		await expect(run.result).rejects.toThrow(/is a folder, so it can't be copied to the file/u)
	})

	test('stops copying once aborted', async () => {
		// Arrange
		const folder = await readOnlyFolder({ 'table.json': '{}' })
		const mounted = builtMount('./schemas', { kind: 'folder', source: 'schemas', location: pathToFileURL(`${folder}/`) })
		const controller = new AbortController()
		controller.abort(new Error('Stopped.'))

		// Act
		const run = await runBody(() => workspace.copy(mounted, workspace.folder('schemas'), controller.signal))

		// Assert
		await expect(run.result).rejects.toThrow('Stopped.')
		await expect(stat(path.join(run.workspace, 'schemas'))).rejects.toThrow(/ENOENT/u)
	})
})

/** A folder with `files` in it, read only the way the engine leaves a mount, and writable again once the test ends. */
async function readOnlyFolder(files: Record<string, string>): Promise<string> {
	const folder = path.join(await temporaryDirectory(), 'schemas')
	const folders = new Set([folder])
	for (const [name, content] of Object.entries(files)) {
		const file = path.join(folder, name)
		folders.add(path.dirname(file))
		await mkdir(path.dirname(file), { recursive: true })
		await writeFile(file, content)
		await chmod(file, readOnly)
	}
	for (const each of folders) await chmod(each, readOnly)
	onTestFinished(async () => {
		for (const each of folders) await chmod(each, ownerAll)
	})
	return folder
}
