import { setImmediate } from 'node:timers/promises'
import { duration } from '@mesh-flow/duration'

/**
 * How long work goes on before other work, such as an abort, gets a turn. Time, not a number of
 * lines, because a line takes some patterns a thousand times longer than others.
 */
export const longestTurn = duration.of('20ms')

/**
 * Keeps long synchronous work from holding up everything else: call what this returns between its
 * steps, and it waits for other work once {@link longestTurn} has passed.
 *
 * @throws From the returned function, when `abortSignal` was aborted.
 */
export function takingTurns(abortSignal: AbortSignal): () => Promise<void> {
	let turnStart = performance.now()
	return async () => {
		if (performance.now() - turnStart <= longestTurn.to('ms')) return
		await setImmediate(undefined, { signal: abortSignal })
		turnStart = performance.now()
	}
}
