import type { Duration } from '@mesh-flow/duration'
import type { CloseDeadlines } from '../engine/engine.mts'
import { settleWithin } from '../engine/settle-within.mts'
import { handleShutdown, type ShutdownProcess } from '../shutdown/handle-shutdown.mts'

/** An engine this process serves: what a shutdown closes. */
export interface ForegroundEngine {
	/** Closes the engine within the deadlines: pauses its sandboxes, then closes the backend. */
	close(deadlines: CloseDeadlines): Promise<void>
}

/** What `serveInForeground` takes. */
export interface ServeInForegroundOptions {
	/**
	 * Starts the engine. Its signal aborts when a shutdown comes before it started; when starting
	 * fails, it closes what it opened before it rejects.
	 */
	readonly start: (abortSignal: AbortSignal) => Promise<ForegroundEngine>
	/**
	 * Stops what runs next to the engine before the engine closes, such as `dev`'s watch and UI. It
	 * gets until the pause deadline; shutdown goes on without it after that.
	 */
	readonly stopFirst?: (abortSignal: AbortSignal) => Promise<void>
	/** Where shutdown progress goes. */
	readonly log: (message: string) => void
	/** The process to listen to and exit. Default: `process`. */
	readonly process?: ShutdownProcess
	/** How long pausing may take. Default: what `handleShutdown` takes. */
	readonly pauseTimeout?: Duration
	/** How long closing the backend may take after that. Default: what `handleShutdown` takes. */
	readonly closeTimeout?: Duration
}

/**
 * Starts an engine in this process and serves it until a signal shuts it down, as `serve` and `dev`
 * do: Ctrl+C stops what runs next to it, pauses the running sandboxes and exits (see
 * `handleShutdown`). Resolves once the engine started; rejects when starting fails.
 */
export async function serveInForeground(options: ServeInForegroundOptions): Promise<void> {
	const { start, stopFirst, ...shutdownOptions } = options
	const startup = new AbortController()
	const starting = start(startup.signal)
	handleShutdown({
		...shutdownOptions,
		shutdown: async (deadlines) => {
			startup.abort(new Error('The engine is shutting down.'))
			if (stopFirst) await settleWithin(stopFirst(deadlines.pause), deadlines.pause)
			const engine = await starting.catch(() => undefined)
			await engine?.close(deadlines)
		},
	})
	await starting
}
