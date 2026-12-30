import { describe, expect, test } from 'vitest'
import type { RunLogLine } from '../../app/src/_shared/runs.mts'
import { callLog } from '../../app/src/runs/call-log.mts'

/** A line a host tool's call of run event `event` wrote, or the engine when there is none. */
function line(text: string, event?: string): RunLogLine {
	const at = '2026-12-30T09:00:00.000Z'
	return event === undefined ? { at, source: 'engine', text } : { at, source: 'gitlabClone', text, event }
}

describe('callLog', () => {
	test("keeps each call's newest line, and leaves out lines that name no call", () => {
		// Arrange
		const calls = callLog()

		// Act
		calls.add([line('$ git fetch', '1-1'), line('Paused the sandbox.'), line('Receiving objects: 53%', '1-1'), line('$ git init', '1-2')])

		// Assert
		expect(calls.latest('1-1')?.text).toBe('Receiving objects: 53%')
		expect(calls.latest('1-2')?.text).toBe('$ git init')
		expect(calls.latest('engine')).toBeUndefined()
	})

	test("tells a listener a call's newest line of each batch, until its signal aborts", () => {
		// Arrange
		const calls = callLog()
		const heard: string[] = []
		const listening = new AbortController()
		calls.onLine(
			'1-1',
			({ text }) => {
				heard.push(text)
			},
			listening.signal,
		)

		// Act
		calls.add([line('$ git fetch', '1-1'), line('Receiving objects: 3%', '1-1'), line('$ git init', '1-2')])
		listening.abort()
		calls.add([line('Receiving objects: 53%', '1-1')])

		// Assert
		expect(heard).toEqual(['Receiving objects: 3%'])
		expect(calls.latest('1-1')?.text).toBe('Receiving objects: 53%')
	})
})
