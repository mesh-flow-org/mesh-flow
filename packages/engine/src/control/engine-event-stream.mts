import type { Duration } from '@mesh-flow/duration'
import type { Context } from 'hono'
import type { SignInTarget } from '../engine/sign-in-state.mts'
import type { RunId } from '../runs/run-id.mts'
import { eventStream, streamHeartbeat } from './event-stream.mts'

/** What the engine's event stream follows: its runs, its sign-ins and its connectors' sessions. */
export interface EngineEventSource {
	readonly onRunChange: (listener: (run: RunId) => void, abortSignal: AbortSignal) => void
	readonly onSignInChange: (listener: (target: SignInTarget) => void, abortSignal: AbortSignal) => void
	readonly onSessionChange: (listener: (connector: string) => void, abortSignal: AbortSignal) => void
	/** Calls `listener` when a deploy starts or ends building a sandbox image, until `abortSignal` aborts. */
	readonly onBuildingChange: (listener: () => void, abortSignal: AbortSignal) => void
}

/**
 * `GET /events`: server-sent events that say what changed in the engine, not what it is now, so a
 * reader fetches what it shows. `ready` first, so a reader knows at once that the stream is up and
 * every change from here on reaches it, then `run` with `{ id }` after each change to a run,
 * `sign-in` with `{ connector, site? }` after each change to a sign-in, such as a new code to sign in with,
 * `session` with `{ connector }` after its session may have changed, such as a sign-in that
 * finished, `building` with `{}` when a deploy starts or ends building a sandbox image, and a
 * `heartbeat` every `streamHeartbeat`. A reader that misses heartbeats, or connects again,
 * fetches everything anew.
 */
export function engineEventStream(source: EngineEventSource, heartbeat: Duration = streamHeartbeat) {
	return (context: Context) =>
		eventStream(context, heartbeat, ({ send, closed }) => {
			source.onRunChange((id) => {
				void send({ event: 'run', data: { id } })
			}, closed)
			source.onSignInChange((target) => {
				void send({ event: 'sign-in', data: target })
			}, closed)
			source.onSessionChange((connector) => {
				void send({ event: 'session', data: { connector } })
			}, closed)
			source.onBuildingChange(() => {
				void send({ event: 'building', data: {} })
			}, closed)
			void send({ event: 'ready', data: {} })
		})
}
