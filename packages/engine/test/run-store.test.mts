import { appendFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { temporaryDirectory } from '@mesh-flow/test-support'
import { describe, expect, test } from 'vitest'
import { logPageLines, RunLogLine } from '../src/runs/run-log.mts'
import type { RunRecord } from '../src/runs/run-record.mts'
import { openRunStore, runDirectory } from '../src/runs/run-store.mts'

function record(id: string, createdAt: string): RunRecord {
	return {
		id,
		workflow: 'develop',
		trigger: { kind: 'user', id: 'develop' },
		app: {
			version: '0123456789ab',
			entry: 'main.mjs',
			sandbox: { image: 'node:26-slim', cpus: 1, memoryMb: 512 },
			tools: [],
			registries: [],
			sites: [],
			providers: [],
		},
		status: 'running',
		cursor: 3,
		pending: [{ kind: 'input', id: 'story', question: 'Which story?', fields: {} }],
		createdAt,
		updatedAt: createdAt,
	}
}

describe('openRunStore', () => {
	test('loads what it saved, oldest first', async () => {
		// Arrange
		const store = openRunStore(await temporaryDirectory())
		const newer = record('run-00000000000b', '2026-11-07T12:00:00.000Z')
		const older = record('run-00000000000a', '2026-11-06T12:00:00.000Z')

		// Act
		await Promise.all([store.save(newer), store.save(older)])
		const { records, problems } = await store.loadAll()

		// Assert
		expect(records).toEqual([older, newer])
		expect(problems).toEqual([])
	})

	test('leaves an event that is still being appended for the next read', async () => {
		// Arrange
		const root = await temporaryDirectory()
		const store = openRunStore(root)
		await store.appendEvents('run-00000000000a', [{ id: '1', type: 'started', at: '2026-11-07T12:00:00.000Z' }])
		await appendFile(path.join(runDirectory(root, 'run-00000000000a'), 'events.jsonl'), '{"id":"2","ty')

		// Act
		const events = await store.events('run-00000000000a')

		// Assert
		expect(events.map((event) => event.id)).toEqual(['1'])
	})

	test('keeps the last of several saves of one run', async () => {
		// Arrange
		const store = openRunStore(await temporaryDirectory())
		const first = record('run-00000000000a', '2026-11-07T12:00:00.000Z')

		// Act
		void store.save(first)
		void store.save({ ...first, cursor: 4 })
		await store.save({ ...first, cursor: 5 })
		const { records } = await store.loadAll()

		// Assert
		expect(records.map((loaded) => loaded.cursor)).toEqual([5])
	})

	test('skips and reports a record it cannot read', async () => {
		// Arrange
		const directory = await temporaryDirectory()
		const store = openRunStore(directory)
		await store.save(record('run-00000000000a', '2026-11-07T12:00:00.000Z'))
		await mkdir(path.join(directory, 'run-00000000000b'))
		await writeFile(path.join(directory, 'run-00000000000b', 'run.json'), '{ "half": ')

		// Act
		const { records, problems } = await store.loadAll()

		// Assert
		expect(records).toHaveLength(1)
		expect(problems).toEqual([expect.stringContaining('run-00000000000b')])
	})

	test('lists a run directory without a record as an orphan', async () => {
		// Arrange
		const root = await temporaryDirectory()
		const store = openRunStore(root)
		await store.save(record('run-00000000000a', '2026-11-06T12:00:00.000Z'))
		await mkdir(runDirectory(root, 'run-00000000000b'))

		// Act
		const { records, orphans } = await store.loadAll()

		// Assert
		expect(records.map((loaded) => loaded.id)).toEqual(['run-00000000000a'])
		expect(orphans).toEqual(['run-00000000000b'])
	})

	test('appends events and reads them back in order', async () => {
		// Arrange
		const store = openRunStore(await temporaryDirectory())
		const at = '2026-11-07T12:00:00.000Z'

		// Act
		await store.appendEvents('run-00000000000a', [{ id: '1', type: 'started', at }])
		await store.appendEvents('run-00000000000a', [{ id: '2', parentId: '1', type: 'log', at, line: 'hello' }])

		// Assert
		expect(await store.events('run-00000000000a')).toEqual([
			{ id: '1', type: 'started', at },
			{ id: '2', parentId: '1', type: 'log', at, line: 'hello' },
		])
	})

	test("appends to a run's log and reads it back a page at a time from a cursor", async () => {
		// Arrange
		const store = openRunStore(await temporaryDirectory())
		const id = 'run-00000000000a'
		await store.save(record(id, '2026-11-07T12:00:00.000Z'))
		const at = '2026-12-30T08:00:00.000Z'
		const lines = Array.from({ length: logPageLines + 1 }, (_, index) => ({ at, source: 'gitlabClone', text: `line ${String(index)}` }))

		// Act
		await store.appendLog(id, [{ at, source: 'engine', text: 'Making a sandbox.' }])
		await store.appendLog(id, lines)
		const first = await store.log(id, 0)
		const second = await store.log(id, first.cursor)
		const last = await store.log(id, second.cursor)

		// Assert
		expect(first.lines).toHaveLength(logPageLines)
		expect(first.lines[0]).toEqual({ at, source: 'engine', text: 'Making a sandbox.' })
		expect(second.lines.map((line) => line.text)).toEqual([`line ${String(logPageLines - 1)}`, `line ${String(logPageLines)}`])
		expect(first.more).toBe(true)
		expect(second).toMatchObject({ cursor: logPageLines + 2, more: false })
		expect(last).toEqual({ lines: [], cursor: logPageLines + 2, more: false })
	})

	test("writes the log lines that come while the run's record is being saved in one append after it, in order", async () => {
		// Arrange
		const root = await temporaryDirectory()
		const store = openRunStore(root)
		const id = 'run-00000000000c'
		await store.save(record(id, '2026-11-07T12:00:00.000Z'))
		const at = '2026-12-30T08:00:00.000Z'
		const line = (text: string) => ({ at, source: 'gitlabClone', text })

		// Act
		const saving = store.save(record(id, '2026-11-07T12:00:01.000Z'))
		const appends = ['one', 'two', 'three'].map((text) => store.appendLog(id, [line(text)]))
		await Promise.all([saving, ...appends])
		const log = await readFile(path.join(runDirectory(root, id), 'log.jsonl'), 'utf8')

		// Assert
		expect(new Set(appends).size).toBe(1)
		const texts = log
			.trimEnd()
			.split('\n')
			.map((written) => RunLogLine.parse(JSON.parse(written)).text)
		expect(texts).toEqual(['one', 'two', 'three'])
	})

	test('drops log lines of a run whose directory is gone, without making it again', async () => {
		// Arrange
		const root = await temporaryDirectory()
		const store = openRunStore(root)

		// Act
		await store.appendLog('run-00000000000b', [{ at: '2026-12-30T08:00:00.000Z', source: 'engine', text: 'Late.' }])

		// Assert
		expect(await readdir(root)).toEqual([])
		expect(await store.log('run-00000000000b', 0)).toEqual({ lines: [], cursor: 0, more: false })
	})

	test('refuses an id that is not a run id', () => {
		// Arrange
		const root = '/runs'

		// Act
		const resolve = () => runDirectory(root, '../etc')

		// Assert
		expect(resolve).toThrow()
	})

	test('copies nothing, and leaves nothing behind, when copying the app is aborted', async () => {
		// Arrange
		const root = await temporaryDirectory()
		const store = openRunStore(root)
		const id = 'run-00000000000a'
		const tarball = path.join(await temporaryDirectory(), 'app.tgz')
		await writeFile(tarball, 'a built app')

		// Act
		const saving = store.saveApp(id, tarball, AbortSignal.abort(new Error('Ctrl+C')))

		// Assert
		await expect(saving).rejects.toMatchObject({ name: 'AbortError' })
		expect(await readdir(runDirectory(root, id))).toEqual([])
	})
})
