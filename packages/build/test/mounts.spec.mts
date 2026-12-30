import { execFile } from 'node:child_process'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { appMountsFolder, type WorkflowsDescription } from '@mesh-flow/protocol'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { buildApp } from '../src/build-app.mts'
import { appRepository, describingEntry } from './support/app-repository.mts'
import { temporaryDirectory } from '@mesh-flow/test-support'

const abortSignal = new AbortController().signal

const run = promisify(execFile)

/** `mount` from the sources of `@mesh-flow/core`, as the app's installed `@mesh-flow/core` gives it. */
const mountModule = pathToFileURL(path.join(import.meta.dirname, '../../core/src/mount/mount.mts')).href

/** Set when the built app is to print what it mounted instead of describing itself. */
const printVariable = 'MESH_FLOW_TEST_PRINT_MOUNTS'

const description: WorkflowsDescription = {
	sandbox: { image: 'node:26-slim', cpus: 2, memoryMb: 2048, registries: [] },
	workflows: [{ name: 'greet', parameters: { type: 'object' } }],
	triggers: [{ kind: 'user', id: 'greet', workflow: 'greet' }],
	tools: [],
	sites: [],
	providers: [],
	models: [],
	ui: {},
}

describe('mounts', () => {
	test('packs an imported Markdown file and what its links point at, with the links pointing at the packed copies', async () => {
		// Arrange
		const guide = [
			'# Guide',
			'',
			'The schemas are in [schemas](../schemas/#tables), the style in [style](./style.md).',
			'',
			'`[not a link](./missing.md)`',
			'',
			'```',
			'[nor this](./missing.md)',
			'```',
			'',
			'See [the site](https://example.com) and [above](#guide).',
			'',
		].join('\n')
		const directory = await mountingApp({
			'workflows/run.mts': `import guide from '../prompts/guide.md'\nexport const printed = { path: guide.path, content: guide.content }\n`,
			'prompts/guide.md': guide,
			'prompts/style.md': 'Tabs.\n',
			'schemas/table.json': '{}\n',
			'schemas/nested/view.json': '{}\n',
			'schemas/local.secret': 'ignored\n',
			'.gitignore': '*.secret\n',
		})
		const out = await outFolder()

		// Act
		await buildApp({ directory, out, abortSignal })
		const printed = await printedMounts(out, z.object({ path: z.string(), content: z.string() }))

		// Assert
		expect(belowMounts(printed.path)).toMatch(/^[\da-f]{12}\/prompts\/guide\.md$/u)
		const [schemasLink = '', styleLink = ''] = [...printed.content.matchAll(/\]\(([^)]+)\)/gu)].map((match) => match[1] ?? '')
		expect(schemasLink).toMatch(/\/mounts\/[\da-f]{12}\/schemas\/#tables$/u)
		expect(styleLink).toMatch(/\/mounts\/[\da-f]{12}\/prompts\/style\.md$/u)
		expect(printed.content).toContain('`[not a link](./missing.md)`')
		expect(printed.content).toContain('[nor this](./missing.md)')
		expect(printed.content).toContain('[the site](https://example.com) and [above](#guide)')
		const schemasFolder = linkedFile(schemasLink)
		const schemasFiles = (await readdir(schemasFolder, { recursive: true })).map((name) => name.replaceAll(path.sep, '/'))
		expect(schemasFiles.toSorted()).toEqual(['nested', 'nested/view.json', 'table.json'])
		const packedGuide = await readFile(printed.path, 'utf8')
		const relativeSchemas = /\[schemas\]\(([^)#]+)/u.exec(packedGuide)?.[1] ?? ''
		expect(belowMounts(path.resolve(path.dirname(printed.path), relativeSchemas))).toBe(belowMounts(schemasFolder).replace(/\/$/u, ''))
		expect(await readFile(linkedFile(styleLink), 'utf8')).toBe('Tabs.\n')
	})

	test('resolves a mount of a file or folder relative to the file that calls it', async () => {
		// Arrange
		const directory = await mountingApp({
			'workflows/run.mts': [
				`import { mount } from '@mesh-flow/core'`,
				`import * as core from '@mesh-flow/core'`,
				`const schemas = mount('../schemas')`,
				'const config = core.mount(`../config.json`)',
				'export const printed = { schemas: schemas.path, config: config.path, kinds: [schemas.kind, config.kind] }',
				'',
			].join('\n'),
			'schemas/table.json': '{}\n',
			'config.json': '{ "strict": true }\n',
		})
		const out = await outFolder()

		// Act
		await buildApp({ directory, out, abortSignal })
		const printed = await printedMounts(out, z.object({ schemas: z.string(), config: z.string(), kinds: z.array(z.string()) }))

		// Assert
		expect(printed.kinds).toEqual(['folder', 'file'])
		expect(belowMounts(printed.schemas)).toMatch(/^[\da-f]{12}\/schemas\/$/u)
		expect(await readFile(path.join(printed.schemas, 'table.json'), 'utf8')).toBe('{}\n')
		expect(await readFile(printed.config, 'utf8')).toBe('{ "strict": true }\n')
	})

	test('gives mounts a search that works in the built app, named after where they are in the repository', async () => {
		// Arrange
		const directory = await mountingApp({
			'workflows/run.mts': [
				`import { mount } from '@mesh-flow/core'`,
				`import guide from '../prompts/guide.md'`,
				`const context = { abortSignal: new AbortController().signal }`,
				`const schemas = mount('../schemas')`,
				`export const printed = async () => {`,
				`	const tables = await schemas.search({ query: 'TABLE \\\\w+', regex: true, files: '*.sql' }, context)`,
				`	const commits = await guide.search({ query: 'commit' }, context)`,
				`	const readme = await schemas.search({ query: 'The table' }, context)`,
				'	return {',
				'		names: [schemas.search.name, guide.search.name],',
				'		lines: tables.hits.map((hit) => hit.text),',
				'		headings: [...commits.hits, ...readme.hits].map((hit) => hit.heading),',
				'	}',
				'}',
				'',
			].join('\n'),
			'schemas/nested/orders.sql': 'create table orders\n',
			'schemas/readme.md': '# Tables\n\nThe table orders.\n',
			'prompts/guide.md': '# Guide\n\n## Git\n\nSmall commits.\n',
		})
		const out = await outFolder()

		// Act
		await buildApp({ directory, out, abortSignal })
		const printed = await printedMounts(
			out,
			z.object({ names: z.array(z.string()), lines: z.array(z.string()), headings: z.array(z.string()) }),
		)

		// Assert
		expect(printed).toEqual({
			names: ['searchSchemas', 'searchGuide'],
			lines: ['create table orders'],
			headings: ['# Guide > ## Git', '# Tables'],
		})
	})

	test('puts a hash of the content in the path, so a loop that names it starts over when it changes', async () => {
		// Arrange
		const directory = await mountingApp({
			'workflows/run.mts': `import { mount } from '@mesh-flow/core'\nexport const printed = { path: mount('../schemas').path }\n`,
			'schemas/table.json': '{}\n',
		})
		const [before, after] = [await outFolder(), await outFolder()]
		await buildApp({ directory, out: before, abortSignal })
		await writeFile(path.join(directory, 'schemas/table.json'), '{ "changed": true }\n')

		// Act
		await buildApp({ directory, out: after, abortSignal })

		// Assert
		const Printed = z.object({ path: z.string() })
		const paths = [(await printedMounts(before, Printed)).path, (await printedMounts(after, Printed)).path].map(belowMounts)
		expect(paths[0]).not.toBe(paths[1])
	})

	test.each([
		['a path that is not a string literal', { 'workflows/run.mts': mountOf('`../${"schemas"}`') }, /mount takes a string literal/u],
		['a path outside the app', { 'workflows/run.mts': mountOf("'../../'") }, /outside the app's repository/u],
		[
			'a path git ignores',
			{ 'workflows/run.mts': mountOf("'../.env'"), '.env': 'KEY=secret\n', '.gitignore': '.env\n' },
			/git ignores \.env/u,
		],
		['a path that is not there', { 'workflows/run.mts': mountOf("'../schemas'") }, /isn't there/u],
		[
			'a link to a file that is not there',
			{ 'workflows/run.mts': `import guide from '../guide.md'\nexport const printed = guide.content\n`, 'guide.md': '[gone](./gone.md)\n' },
			/A link in guide\.md can't be mounted: \.\/gone\.md/u,
		],
	])('fails the build on %s', async (_name, files, message) => {
		// Arrange
		const directory = await mountingApp(files)

		// Act
		const built = buildApp({ directory, out: await outFolder(), abortSignal })

		// Assert
		await expect(built).rejects.toThrow(message)
	})

	test('fails the build when the app is not in a git repository, which says what is ignored', async () => {
		// Arrange
		const directory = await mountingApp({ 'workflows/run.mts': mountOf("'../schemas'"), 'schemas/table.json': '{}\n' }, { git: false })

		// Act
		const built = buildApp({ directory, out: await outFolder(), abortSignal })

		// Assert
		await expect(built).rejects.toThrow(/Mounts need the app in a git repository/u)
	})
})

/** A workflow file that mounts `specifier`. */
function mountOf(specifier: string): string {
	return `import { mount } from '@mesh-flow/core'\nexport const printed = { path: mount(${specifier}).path }\n`
}

/**
 * An app repository whose entry imports `workflows/run.mts` and prints its `printed`, or what that
 * returns, when asked to, with `@mesh-flow/core` installed and, unless left out, git set up.
 */
async function mountingApp(files: Record<string, string>, options: { readonly git?: boolean } = {}): Promise<string> {
	const entry = `import { printed } from './workflows/run.mts'
if (process.env.${printVariable} !== undefined) {
	console.log(JSON.stringify(typeof printed === 'function' ? await printed() : printed))
	process.exit(0)
}
${describingEntry(description)}`
	const directory = await appRepository({
		files: { 'main.mts': entry, 'greeting.mts': `export const greeting: string = 'Hello'\n`, ...files },
		packages: {
			greeting: { files: { 'index.js': `export const punctuation = '!'\n` } },
			'@mesh-flow/core': { files: { 'index.js': `export { mount } from '${mountModule}'\n` } },
		},
	})
	if (options.git !== false) await run('git', ['init', '--quiet'], { cwd: directory })
	return directory
}

/** A fresh folder for a built app. */
async function outFolder(): Promise<string> {
	return path.join(await temporaryDirectory(), 'app')
}

/** Runs the built app from another working directory and returns what it printed. */
async function printedMounts<Printed>(out: string, schema: z.ZodType<Printed>): Promise<Printed> {
	const { stdout } = await run(process.execPath, [path.join(out, 'main.mjs')], {
		cwd: await temporaryDirectory(),
		env: { ...process.env, [printVariable]: 'yes' },
	})
	return schema.parse(JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null'))
}

/** The part of a path below the built app's mounts folder, POSIX, such as `0123456789ab/schemas/`. */
function belowMounts(file: string): string {
	const posix = file.replaceAll(path.sep, '/')
	const folder = `/${appMountsFolder}/`
	return posix.slice(posix.lastIndexOf(folder) + folder.length)
}

/** A link in an imported file's content, an absolute path in URL form, as a path on this machine. */
function linkedFile(link: string): string {
	return fileURLToPath(new URL(link.split('#')[0] ?? '', 'file://'))
}
