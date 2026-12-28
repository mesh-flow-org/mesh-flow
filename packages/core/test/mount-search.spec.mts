import { mkdir, readdir, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { duration } from '@mesh-flow/duration'
import { settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { callsTool, scriptedModel, textOf } from '@mesh-flow/test-support/scripted-model'
import { describe, expect, expectTypeOf, vi } from 'vitest'
import { agent } from '../src/agent/agent.mts'
import { succeed } from '../src/exits/succeed.mts'
import { builtMount, type MountedFile, type MountedPath } from '../src/mount/mount.mts'
import { renderValue } from '../src/render/to-prompt.mts'
import { maxLineLength } from '../src/search/cut-line.mts'
import { maxMarkdownLength, mountedHeadings } from '../src/search/markdown-headings.mts'
import { maxFileBytes, searchFiles } from '../src/search/search-files.mts'
import { maxHits } from '../src/search/search-result.mts'
import { searchToolName } from '../src/search/search-tool.mts'
import { longestTurn } from '../src/search/turns.mts'
import { ToolInputError } from '../src/tool/tool.mts'
import { runBody } from './support/run-body.mts'

/** More files than a search gets through before it's aborted. */
const manyFiles = 2000

/** How long a stopped search may take to settle. */
const promptly = duration.of('1s')

describe("a mounted folder's search", () => {
	test('finds lines in every file, with the lines around them, whatever the case', async ({ abortSignal }) => {
		// Arrange
		const { mounted, folder } = await mountedFolder({
			'orders.sql': 'BEGIN;\ncreate table orders (\n\tid int\n);\n',
			'nested/users.sql': 'CREATE TABLE users (id int);\n',
			'readme.txt': 'Nothing here.\n',
		})

		// Act
		const found = await mounted.search({ query: 'CREATE TABLE' }, { abortSignal })

		// Assert
		const users = path.join(folder, 'nested', 'users.sql')
		const orders = path.join(folder, 'orders.sql')
		expect(found).toMatchObject({
			total: 2,
			files: [users, orders],
			hits: [
				{ path: users, line: 1, text: 'CREATE TABLE users (id int);', before: [], after: [] },
				{ path: orders, line: 2, text: 'create table orders (', before: ['BEGIN;'], after: ['\tid int'] },
			],
		})
		expect(await renderValue(found)).toBe(
			`2 matching lines:\n\n${users}\n\n1: CREATE TABLE users (id int);\n\n${orders}\n\n1- BEGIN;\n2: create table orders (\n3- \tid int`,
		)
	})

	test('looks at case, reads a regular expression and narrows the files when asked to', async ({ abortSignal }) => {
		// Arrange
		const { mounted, folder } = await mountedFolder({ 'a.sql': 'id INT\nid int\n', 'deep/b.sql': 'id int\n', 'c.txt': 'id int\n' })

		// Act
		const found = await mounted.search({ query: String.raw`^id\s+int$`, regex: true, caseSensitive: true, files: '*.sql' }, { abortSignal })

		// Assert
		expect(found.hits.map(({ path: file, line }) => [file, line])).toEqual([
			[path.join(folder, 'a.sql'), 2],
			[path.join(folder, 'deep', 'b.sql'), 1],
		])
	})

	test('finds files by name with files alone, hidden ones too', async ({ abortSignal }) => {
		// Arrange
		const { mounted, folder } = await mountedFolder({ 'a.json': '{}', '.hidden/b.json': '{}', 'c.txt': '' })

		// Act
		const found = await mounted.search({ files: '**/*.json' }, { abortSignal })

		// Assert
		expect(found).toMatchObject({ total: 2, hits: [], files: [path.join(folder, '.hidden', 'b.json'), path.join(folder, 'a.json')] })
	})

	test.for([
		['nested/*.sql', ['nested/b.sql']],
		['./nested/*.sql', ['nested/b.sql']],
		['nested/**', ['nested/b.sql', 'nested/deep/c.sql']],
		['**/deep/*.sql', ['nested/deep/c.sql']],
		['nested/**/*.sql', ['nested/b.sql', 'nested/deep/c.sql']],
		['./*.sql', ['a.sql']],
		['*.sql', ['a.sql', 'nested/b.sql', 'nested/deep/c.sql']],
		['{a,b}.sql', ['a.sql', 'nested/b.sql']],
		['[ac].sql', ['a.sql', 'nested/deep/c.sql']],
		['.github/*', ['.github/build.yml']],
		['?.sql', ['a.sql', 'nested/b.sql', 'nested/deep/c.sql']],
		['nested?b.sql', []],
	] as const)('takes the files of %s', async ([files, expected], { abortSignal }) => {
		// Arrange
		const { mounted, folder } = await mountedFolder({ 'a.sql': '', 'nested/b.sql': '', 'nested/deep/c.sql': '', '.github/build.yml': '' })

		// Act
		const found = await mounted.search({ files }, { abortSignal })

		// Assert
		expect(found.files).toEqual(expected.map((file) => path.join(folder, file)))
	})

	test('is not held up by a glob that would make a backtracking matcher hang', async ({ abortSignal }) => {
		// Arrange
		const { mounted } = await mountedFolder({ ['a'.repeat(200)]: '' })

		// Act
		const searching = mounted.search({ files: `${'*a'.repeat(50)}*b` }, { abortSignal })

		// Assert
		await expect(settlesWithin(searching, promptly)).resolves.toMatchObject({ total: 0 })
	})

	test('names a file that is too large, and searches the others', async ({ abortSignal }) => {
		// Arrange
		const { mounted, folder } = await mountedFolder({ 'dump.sql': '', 'orders.sql': 'needle' })
		const dump = path.join(folder, 'dump.sql')
		await truncate(dump, maxFileBytes + 1)

		// Act
		const found = await mounted.search({ query: 'needle' }, { abortSignal })

		// Assert
		expect(found).toMatchObject({ total: 1, skipped: [dump] })
		expect(await renderValue(found)).toContain(`Not searched, because they're too large: ${dump}`)
	})

	test('finds no line after the last line break', async ({ abortSignal }) => {
		// Arrange
		const { mounted } = await mountedFolder({ 'a.txt': 'one\n\ntwo\n' })

		// Act
		const found = await mounted.search({ query: '^$', regex: true }, { abortSignal })

		// Assert
		expect(found.hits.map(({ line }) => line)).toEqual([2])
	})

	test('cuts a long line around the match when lower case is longer', async ({ abortSignal }) => {
		// Arrange
		const { mounted } = await mountedFolder({ 'a.txt': `${'İ'.repeat(1000)}needle${'b'.repeat(1000)}` })

		// Act
		const found = await mounted.search({ query: 'NEEDLE' }, { abortSignal })

		// Assert
		expect(found.hits[0]?.text).toContain('needle')
	})

	test('says so when nothing is found', async ({ abortSignal }) => {
		// Arrange
		const { mounted } = await mountedFolder({ 'a.txt': 'something else' })

		// Act
		const found = await mounted.search({ query: 'missing' }, { abortSignal })

		// Assert
		expect(found).toMatchObject({ total: 0, hits: [], files: [] })
		expect(await renderValue(found)).toBe('No matching lines found.')
	})

	test('skips binary files, and cuts a very long line to the part around the match', async ({ abortSignal }) => {
		// Arrange
		const { mounted, folder } = await mountedFolder({
			'image.bin': 'needle\0',
			'bundle.js': `${'a'.repeat(5000)}needle${'b'.repeat(5000)}`,
		})

		// Act
		const found = await mounted.search({ query: 'needle' }, { abortSignal })

		// Assert
		expect(found.files).toEqual([path.join(folder, 'bundle.js')])
		expect(found.hits[0]?.text).toMatch(/^…a+needleb+…$/u)
		expect(found.hits[0]?.text.length).toBe(maxLineLength + '……'.length)
	})

	test.skipIf(process.platform === 'win32')('does not follow links out of the mount', async ({ abortSignal }) => {
		// Arrange
		const outside = await temporaryDirectory()
		await writeFile(path.join(outside, 'secret.txt'), 'needle')
		const { mounted, folder } = await mountedFolder({ 'a.txt': 'hay' })
		await symlink(outside, path.join(folder, 'folder-link'))
		await symlink(path.join(outside, 'secret.txt'), path.join(folder, 'file-link.txt'))

		// Act
		const found = await mounted.search({ query: 'needle' }, { abortSignal })

		// Assert
		expect(found.total).toBe(0)
	})

	test.for([
		['neither a query nor files', {}, /Give a query, files, or both/u],
		['a bad regular expression', { query: '(', regex: true }, /Not a usable RE2 regular expression/u],
		['a regular expression that is too large', { query: String.raw`\w{900}`.repeat(3), regex: true }, /repeats too much/u],
		['one that is only too large without case', { query: '(?:AA|AB|Ab){900}', regex: true }, /repeats too much/u],
		['a glob that leaves the mount', { files: '../**' }, /has to stay inside the folder/u],
		['an absolute glob', { files: '/etc/*' }, /has to stay inside the folder/u],
		['a query of more than one line', { query: 'a\nb' }, /has to be a single line/u],
		['a glob that leaves files out', { files: '!nested/**' }, /no way to leave files out/u],
		['a glob with a group', { files: '+(a|b)*.sql' }, /no way to leave files out/u],
		['a glob with ** inside a name', { files: '{nested/**,a.sql}' }, /\*\* between slashes/u],
		['a glob with a range', { files: '{1..3}.sql' }, /It takes \*/u],
		['a glob with a wildcard in brackets', { files: '[?a].sql' }, /only plain characters in \[\]/u],
		['a glob with a brace in brackets', { files: '[{].sql' }, /only plain characters in \[\]/u],
		['a glob with a slash in brackets', { files: '[a/b].sql' }, /only plain characters in \[\]/u],
		['a glob with a slash after a bracket in brackets', { files: 'x[]/]a' }, /only plain characters in \[\]/u],
		['a glob with an escape', { files: String.raw`\d.sql` }, /no escapes/u],
		['an unfinished glob', { files: '{a' }, /all closed/u],
		['a glob of unusual length', { files: '*'.repeat(100_000) }, /Too big/u],
	] as const)('refuses %s, which an agent gets back to fix', async ([, input, message], { abortSignal }) => {
		// Arrange
		const { mounted } = await mountedFolder({ 'a.txt': '' })

		// Act
		const searching = mounted.search(input, { abortSignal })

		// Assert
		await expect(searching).rejects.toThrow(ToolInputError)
		await expect(searching).rejects.toThrow(message)
	})

	test('gives the first matches of many, and keeps all of them in the workspace', async () => {
		// Arrange
		const matchCount = maxHits + 1
		const { mounted } = await mountedFolder({
			'log.txt': Array.from({ length: matchCount }, (_, index) => `match ${index + 1}`).join('\n'),
		})

		// Act
		const run = await runBody(async () => {
			const found = await mounted.search({ query: 'match' })
			return {
				found,
				text: await renderValue(found),
				full: await readFile(found.fullResult ?? '', 'utf8'),
				kept: await readdir(path.dirname(found.fullResult ?? '')),
			}
		})
		const result = await run.result

		// Assert
		expect(result).toMatchObject({ found: { total: matchCount, hits: { length: maxHits } } })
		expect(result).toHaveProperty(
			'text',
			expect.stringContaining(`${matchCount} matching lines, of which the first ${maxHits}. All of them are in ${run.workspace}`),
		)
		expect(result).toHaveProperty('kept.length', 1)
		expect(result).toHaveProperty('full', expect.stringContaining(`${matchCount}: match ${matchCount}`))
	})

	test('leaves no partial file when the full result cannot be written', async () => {
		// Arrange
		const { mounted } = await mountedFolder({ 'log.txt': 'match\n'.repeat(maxHits + 1) })

		// Act
		const run = await runBody(async () => {
			const { fullResult = '' } = await mounted.search({ query: 'match' })
			// A folder where the file goes, so moving it into place fails.
			await rm(fullResult)
			await mkdir(path.join(fullResult, 'taken'), { recursive: true })
			const [again] = await Promise.allSettled([mounted.search({ query: 'match' })])
			return { status: again.status, kept: await readdir(path.dirname(fullResult)) }
		})

		// Assert
		await expect(run.result).resolves.toMatchObject({ status: 'rejected', kept: { length: 1 } })
	})

	test('stops promptly when the run stops in the middle of a big folder', async () => {
		// Arrange
		const files = Object.fromEntries(Array.from({ length: manyFiles }, (_, index) => [`${index}.txt`, 'needle\n'.repeat(100)]))
		const { mounted } = await mountedFolder(files)
		const run = await runBody(() => mounted.search({ query: 'needle' }))
		await vi.waitFor(() => {
			expect(run.channel.events.map(({ type }) => type)).toContain('tool-call')
		})

		// Act
		run.controller.abort(new Error('Stopped.'))
		const outcome = await settlesWithin(run.outcome, promptly)

		// Assert
		expect(outcome.status).toBe('failed')
		await expect(run.result).rejects.toThrow('Stopped.')
	})

	test('stops after the line being matched once aborted, however long it takes', async () => {
		// Arrange
		const { folder } = await mountedFolder({ 'long.txt': 'line\n'.repeat(100) })
		const controller = new AbortController()
		let matched = 0
		const slowAndAborting = () => {
			matched += 1
			controller.abort(new Error('Stopped.'))
			const start = performance.now()
			while (performance.now() - start <= longestTurn.to('ms'));
			return undefined
		}

		// Act
		const searching = searchFiles([path.join(folder, 'long.txt')], slowAndAborting, controller.signal)

		// Assert
		await expect(searching).rejects.toThrow(/aborted/u)
		expect(matched).toBe(1)
	})
})

describe("a mounted file's search", () => {
	test('names the headings a line falls under, and takes no heading from code or front matter', async ({ abortSignal }) => {
		// Arrange
		const guide = await mountedGuide(
			[
				'---',
				'title: needle',
				'---',
				'# Guide',
				'',
				'Setup',
				'-----',
				'',
				'```',
				'# not a heading',
				'needle',
				'```',
				'### Deep ###',
				'needle',
				'## Next',
				'needle',
			].join('\n'),
		)

		// Act
		const found = await guide.search({ query: 'needle' }, { abortSignal })

		// Assert
		expect(found.hits.map(({ line, heading }) => [line, heading])).toEqual([
			[2, undefined],
			[11, '# Guide > ## Setup'],
			[14, '# Guide > ## Setup > ### Deep'],
			[16, '# Guide > ## Next'],
		])
		expect(await renderValue(found)).toContain('# Guide > ## Next\n\n15- ## Next\n16: needle')
	})

	test('reads headings after a byte order mark, and none from quotes and lists', async ({ abortSignal }) => {
		// Arrange
		const guide = await mountedGuide('\uFEFF# Guide\n\n> # Quoted\n\n- ## Listed\n\nneedle')

		// Act
		const found = await guide.search({ query: 'needle' }, { abortSignal })

		// Assert
		expect(found.hits[0]?.heading).toBe('# Guide')
	})

	test('cuts a very long heading', async ({ abortSignal }) => {
		// Arrange
		const guide = await mountedGuide(`# ${'a'.repeat(maxLineLength * 10)}\n\nmore\n\nneedle`)

		// Act
		const found = await guide.search({ query: 'needle' }, { abortSignal })

		// Assert
		expect(found.hits[0]?.heading).toBe(`# ${'a'.repeat(maxLineLength)}…`)
	})

	test('leaves the headings out of Markdown that takes too long to read', async ({ abortSignal }) => {
		// Arrange
		const file = '/mesh-flow/app/mounts/0123456789ab/long.md'

		// Act
		const headingOf = await mountedHeadings(file, `# Guide\n${' '.repeat(maxMarkdownLength)}`, abortSignal)

		// Assert
		expect(headingOf(1)).toBeUndefined()
	})

	test('stops reading headings once aborted, and reads them for the next search', async ({ abortSignal }) => {
		// Arrange
		const file = '/mesh-flow/app/mounts/0123456789ab/lists.md'
		// Slow to parse: a second or more.
		const markdown = `# Guide\n\n${'- a\n\nb\n\n'.repeat(4000)}`
		const controller = new AbortController()

		// Act
		const stopped = mountedHeadings(file, markdown, controller.signal)
		controller.abort(new Error('Stopped.'))

		// Assert
		await expect(settlesWithin(stopped, promptly)).rejects.toThrow(/aborted/u)
		const next = await mountedHeadings(file, '# Guide', abortSignal)
		expect(next(1)).toBe('# Guide')
	})

	test.for([
		['emphasis', '*a_ '],
		['links', '[a]('],
		['a table', '| [x] | [ ] | text |\n'],
		['nested quotes', '>'],
		['nested lists', '- '],
	] as const)('gets through Markdown full of %s promptly', async ([name, part], { abortSignal }) => {
		// Arrange
		const file = `/mesh-flow/app/mounts/0123456789ab/${name}.md`
		const markdown = part.repeat(Math.floor(maxMarkdownLength / part.length))
		const start = performance.now()

		// Act
		await mountedHeadings(file, markdown, abortSignal)

		// Assert
		expect(performance.now() - start).toBeLessThan(promptly.to('ms'))
	})

	test('leaves the headings out of Markdown with a hundred quotes in each other', async ({ abortSignal }) => {
		// Arrange
		const file = '/mesh-flow/app/mounts/0123456789ab/nested.md'

		// Act
		const headingOf = await mountedHeadings(file, `# Guide\n${'>'.repeat(100)}`, abortSignal)

		// Assert
		expect(headingOf(1)).toBeUndefined()
	})

	test('keeps the headings of Markdown with long rules in it', async ({ abortSignal }) => {
		// Arrange
		const guide = await mountedGuide(`# Guide\n\n${'-'.repeat(200)}\n\n${'*'.repeat(200)}\n\nneedle`)

		// Act
		const found = await guide.search({ query: 'needle' }, { abortSignal })

		// Assert
		expect(found.hits[0]?.heading).toBe('# Guide')
	})

	test('reads the headings of a file once, for every search', async ({ abortSignal }) => {
		// Arrange
		const file = '/mesh-flow/app/mounts/0123456789ab/once.md'

		// Act
		const first = await mountedHeadings(file, '# Guide', abortSignal)
		const second = await mountedHeadings(file, '# Guide', abortSignal)

		// Assert
		expect(second).toBe(first)
		expect(second(1)).toBe('# Guide')
	})

	test('prints lines that follow each other once', async ({ abortSignal }) => {
		// Arrange
		const guide = await mountedGuide('one\nneedle 1\nneedle 2\nfour\nfive\nneedle 6')

		// Act
		const text = await renderValue(await guide.search({ query: 'needle' }, { abortSignal }))

		// Assert
		expect(text).toBe(`3 matching lines:\n\n${guide.path}\n\n1- one\n2: needle 1\n3: needle 2\n4- four\n5- five\n6: needle 6`)
	})

	test('prints hits on the first two lines once', async ({ abortSignal }) => {
		// Arrange
		const guide = await mountedGuide('needle 1\nneedle 2\nthree')

		// Act
		const text = await renderValue(await guide.search({ query: 'needle' }, { abortSignal }))

		// Assert
		expect(text).toBe(`2 matching lines:\n\n${guide.path}\n\n1: needle 1\n2: needle 2\n3- three`)
	})

	test('takes no files', async ({ abortSignal }) => {
		// Arrange
		const file = path.join(await temporaryDirectory(), 'config.json')
		await writeFile(file, '{}')
		const config = builtMount('./config.json', { kind: 'file', location: pathToFileURL(file), source: 'config.json' })

		// Act
		const searching = config.search({ query: '{', files: '*.json' }, { abortSignal })

		// Assert
		await expect(searching).rejects.toThrow(ToolInputError)
	})
})

describe('search in a loop', () => {
	test('is a tool named after the mount, whose text the agent gets', async () => {
		// Arrange
		const { mounted } = await mountedFolder({ 'orders.sql': 'CREATE TABLE orders' })
		const model = scriptedModel([callsTool('searchSchemas', { query: 'orders' }), callsTool('succeed')])
		const helper = agent({ model: model.id })

		// Act
		const run = await runBody(() => helper.loop`Search with ${mounted.search}, then ${succeed()}.`, model)
		await run.result

		// Assert
		expect(textOf(model.requests[0])).toContain('Search with `searchSchemas`, then')
		expect(textOf(model.requests[1])).toContain('1: CREATE TABLE orders')
	})

	test('gives a bad regular expression back to the agent, and goes on', async () => {
		// Arrange
		const { mounted } = await mountedFolder({ 'orders.sql': '' })
		const model = scriptedModel([callsTool('searchSchemas', { query: '(', regex: true }), callsTool('succeed')])
		const helper = agent({ model: model.id })

		// Act
		const run = await runBody(() => helper.loop`Search with ${mounted.search}, then ${succeed()}.`, model)
		await run.result

		// Assert
		expect(textOf(model.requests[1])).toContain('Not a usable RE2 regular expression')
	})

	test('starts the loop over when the mounted content changed, though the prompt reads the same', async () => {
		// Arrange
		const agentStore = path.join(await temporaryDirectory(), 'agents.sqlite')
		const shared = { agentStore, workspace: await temporaryDirectory() }
		const before = await mountedFolder({ 'a.sql': '' })
		const after = await mountedFolder({ 'a.sql': '' })
		const loopWith = async (mounted: MountedPath) => {
			const model = scriptedModel([callsTool('succeed')])
			const helper = agent({ model: model.id })
			const run = await runBody(() => searchingLoop(helper, mounted), { ...model, ...shared })
			await run.result
			await run.outcome
			return model.requests.length
		}

		// Act
		const requests = [await loopWith(before.mounted), await loopWith(before.mounted), await loopWith(after.mounted)]

		// Assert
		expect(requests).toEqual([1, 0, 1])
	})

	test('is one tool for a path mounted twice, and refuses two mounts of one name', async () => {
		// Arrange
		const { mounted, folder } = await mountedFolder({ 'a.sql': '' })
		const again = schemasIn(folder)
		const other = await mountedFolder({ 'b.sql': '' })
		const model = scriptedModel([callsTool('succeed')])
		const helper = agent({ model: model.id })

		// Act
		const same = await runBody(() => helper.loop`${mounted.search} ${again.search} ${succeed()}`, model)
		const clashing = await runBody(() => helper.loop`${mounted.search} ${other.mounted.search} ${succeed()}`, model)

		// Assert
		await expect(same.result).resolves.toBeUndefined()
		await expect(clashing.result).rejects.toThrow(/Two different tools are named searchSchemas/u)
	})
})

describe('searchToolName', () => {
	test.each([
		['folder', 'schemas', 'searchSchemas'],
		['folder', 'docs/api-schemas', 'searchApiSchemas'],
		['folder', 'schemas/api.v1', 'searchApiV1'],
		['file', 'prompts/guide.md', 'searchGuide'],
		['folder', '.github', 'searchGithub'],
		['folder', '.', 'searchMount'],
		['folder', 'docs/手册', 'searchMount'],
		['folder', 'a'.repeat(80), `searchA${'a'.repeat(57)}`],
	] as const)('names the tool for the %s %s %s', (kind, source, expected) => {
		// Act
		const name = searchToolName({ kind, source })

		// Assert
		expect(name).toBe(expected)
	})
})

test('takes files for a mount, and only a query for imported Markdown', () => {
	expectTypeOf<Parameters<MountedPath['search']>[0]>().toHaveProperty('files')
	expectTypeOf<Parameters<MountedFile['search']>[0]>().not.toHaveProperty('files')
})

/** The one call site the reruns share. */
function searchingLoop(helper: ReturnType<typeof agent>, mounted: MountedPath): Promise<void> {
	return helper.loop`Search with ${mounted.search}, then ${succeed()}.`
}

/** A folder named `schemas` with `files` in it, mounted. */
async function mountedFolder(files: Record<string, string>): Promise<{ readonly mounted: MountedPath; readonly folder: string }> {
	const folder = path.join(await temporaryDirectory(), 'schemas')
	await mkdir(folder)
	await Promise.all(
		Object.entries(files).map(async ([name, content]) => {
			const file = path.join(folder, name)
			await mkdir(path.dirname(file), { recursive: true })
			await writeFile(file, content)
		}),
	)
	return { mounted: schemasIn(folder), folder }
}

function schemasIn(folder: string): MountedPath {
	return builtMount('./schemas', { kind: 'folder', location: pathToFileURL(`${folder}/`), source: 'schemas' })
}

async function mountedGuide(markdown: string): Promise<MountedFile> {
	const file = path.join(await temporaryDirectory(), 'guide.md')
	await writeFile(file, markdown)
	return builtMount('./guide.md', { kind: 'file', location: pathToFileURL(file), source: 'guide.md', content: [markdown] })
}
