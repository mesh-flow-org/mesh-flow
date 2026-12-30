import { duration, type Duration } from '@mesh-flow/duration'

/** Takes a process's output in chunks as it comes, and hands it on line by line. */
export interface OutputLines {
	/** Takes the next chunk of output. */
	readonly write: (chunk: string) => void
	/** Hands on what's left after the last line break, once the output ended. */
	readonly end: () => void
}

/** How often a progress line, such as `Receiving objects:  45%`, is handed on at most. */
export const progressEvery: Duration = duration.of('1s')

/**
 * Splits output into lines for `output`. A line ended by `\n` is always handed on. A line ended by
 * `\r` alone is a progress report that the next one overwrites on a terminal, such as git's
 * `Receiving objects:  45% (450/1000)`: one is handed on every {@link progressEvery} at most, so a
 * log shows that it moves without a line for every percent. `now` is the clock.
 *
 * ```ts
 * const lines = outputLines(context.log)
 * subprocess.stderr.on('data', (chunk) => lines.write(String(chunk)))
 * subprocess.stderr.on('end', lines.end)
 * ```
 */
export function outputLines(output: (line: string) => void, now: () => Date = () => new Date()): OutputLines {
	let pending = ''
	let nextProgressAt: Date | undefined
	const handOn = (line: string) => {
		if (line.trim() !== '') output(line)
	}
	return {
		write(chunk) {
			pending += chunk
			for (let ending = pending.search(/[\r\n]/); ending !== -1; ending = pending.search(/[\r\n]/)) {
				// A `\r` at the end of the chunk may be the first half of a `\r\n`, which the next chunk tells.
				if (ending === pending.length - 1 && pending[ending] === '\r') return
				const line = pending.slice(0, ending)
				const isProgress = pending[ending] === '\r' && pending[ending + 1] !== '\n'
				pending = pending.slice(ending + (pending.startsWith('\r\n', ending) ? 2 : 1))
				if (!isProgress) {
					handOn(line)
					continue
				}
				const at = now()
				if (nextProgressAt !== undefined && at < nextProgressAt) continue
				nextProgressAt = progressEvery.after(at)
				handOn(line)
			}
		},
		end() {
			handOn(pending.replace(/\r$/, ''))
			pending = ''
		},
	}
}
