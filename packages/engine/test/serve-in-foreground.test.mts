import { EventEmitter } from 'node:events'
import { duration } from '@mesh-flow/duration'
import { describe, expect, test, vi } from 'vitest'
import { serveInForeground, type ForegroundEngine } from '../src/cli/serve-in-foreground.mts'
import type { CloseDeadlines } from '../src/engine/engine.mts'
import type { ShutdownProcess } from '../src/shutdown/handle-shutdown.mts'
import { neverSettles } from '@mesh-flow/test-support'

/** Short deadlines, so a shutdown that waits on them ends within the test's timeout. */
const shortDeadlines = {
	pauseTimeout: duration.of('200ms'),
	closeTimeout: duration.of('200ms'),
}

function fakeProcess() {
	const events = new EventEmitter()
	const exit = vi.fn<(code: number) => void>()
	const target: ShutdownProcess = {
		on: (event: string, listener: (...parameters: unknown[]) => void) => events.on(event, listener),
		exit,
	}
	return { events, exit, target }
}

/** An engine whose close is recorded and settles at once. */
function fakeEngine() {
	const close = vi.fn((_deadlines: CloseDeadlines) => Promise.resolve())
	const engine: ForegroundEngine = { close }
	return { engine, close }
}

describe('serveInForeground', () => {
	test('stops what runs next to the engine first, then closes the engine and exits', async () => {
		// Arrange
		const { events, exit, target } = fakeProcess()
		const { engine, close } = fakeEngine()
		const order: string[] = []
		close.mockImplementation(() => {
			order.push('engine')
			return Promise.resolve()
		})
		await serveInForeground({
			start: () => Promise.resolve(engine),
			stopFirst: () => {
				order.push('watch')
				return Promise.resolve()
			},
			log: vi.fn(),
			process: target,
		})

		// Act
		events.emit('SIGINT')

		// Assert
		await vi.waitFor(() => {
			expect(exit).toHaveBeenCalledWith(0)
		})
		expect(order).toEqual(['watch', 'engine'])
	})

	test('closes the engine and exits when what runs next to it never stops', async () => {
		// Arrange
		const { events, exit, target } = fakeProcess()
		const { engine, close } = fakeEngine()
		await serveInForeground({
			start: () => Promise.resolve(engine),
			stopFirst: () => neverSettles(),
			log: vi.fn(),
			process: target,
			...shortDeadlines,
		})

		// Act
		events.emit('SIGINT')

		// Assert
		await vi.waitFor(() => {
			expect(exit).toHaveBeenCalledWith(0)
		})
		expect(close).toHaveBeenCalledOnce()
	})

	test('aborts a start that never finishes on its own, and exits', async () => {
		// Arrange
		const { events, exit, target } = fakeProcess()
		const serving = serveInForeground({
			start: (abortSignal) =>
				new Promise<ForegroundEngine>((_resolve, reject) => {
					abortSignal.addEventListener('abort', () => {
						reject(abortSignal.reason)
					})
				}),
			log: vi.fn(),
			process: target,
			...shortDeadlines,
		})

		// Act
		events.emit('SIGINT')

		// Assert
		await expect(serving).rejects.toThrow('shutting down')
		await vi.waitFor(() => {
			expect(exit).toHaveBeenCalledWith(0)
		})
	})

	test('rejects when the engine fails to start', async () => {
		// Arrange
		const { target } = fakeProcess()

		// Act
		const serving = serveInForeground({
			start: () => Promise.reject(new Error('An engine is already running.')),
			log: vi.fn(),
			process: target,
		})

		// Assert
		await expect(serving).rejects.toThrow('already running')
	})
})
