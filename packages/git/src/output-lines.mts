import { duration, type Duration } from '@mesh-flow/duration'

/** Takes a process's output in chunks as it comes, and hands it on line by line. */
export interface OutputLines {
	/** Takes the next chunk of output. */
	readonly write: (chunk: string) => void
	/** Hands on what's left, once the output ended. Nothing is handed on after it. */
	readonly end: () => void
}

/** How often a progress line, such as `Receiving objects:  45%`, is handed on at most. */
export const progressEvery: Duration = duration.of('1s')

/**
 * How long a chunk that ends in `\r` waits for a `\n` at the start of the next one, which makes it
 * the end of an ordinary line, before it counts as a progress report.
 */
export const lineBreakWait: Duration = duration.of('50ms')

/** A report held only until its interval is over. */
const noWait = duration.of('0s')

/** A line break: `\r\n`, `\n`, or a `\r` alone, which ends a progress report. */
const lineBreak = /\r\n|\n|\r/

/**
 * Splits output into lines for `output`. A line ended by `\n` is always handed on. A line ended by
 * `\r` alone is a progress report that the next one overwrites on a terminal, such as git's
 * `Receiving objects:  45% (450/1000)`: one is handed on every {@link progressEvery} at most, so a
 * log shows that it moves without a line for every percent. The newest report always gets out,
 * at the latest {@link progressEvery} after the one before, so a process that stalls shows where
 * it stalled.
 *
 * ```ts
 * const lines = outputLines(context.log)
 * subprocess.stderr.on('data', (chunk) => lines.write(String(chunk)))
 * subprocess.stderr.on('end', lines.end)
 * ```
 */
export function outputLines(output: (line: string) => void): OutputLines {
	let pending = ''
	let nextProgressAt: Date | undefined
	/** The newest progress report that wasn't handed on yet. */
	let heldProgress: string | undefined
	let progressTimer: ReturnType<typeof setTimeout> | undefined
	let ended = false

	const handOn = (line: string) => {
		if (line.trim() !== '') output(line)
	}
	const forgetProgress = () => {
		heldProgress = undefined
		clearTimeout(progressTimer)
		progressTimer = undefined
	}
	const handOnProgress = (line: string) => {
		forgetProgress()
		nextProgressAt = progressEvery.after(new Date())
		handOn(line)
	}
	/** Holds `line` as the newest report until its interval is over, and `waitAtLeast` in any case. */
	const holdProgress = (line: string, waitAtLeast: Duration) => {
		forgetProgress()
		heldProgress = line
		const now = new Date()
		const intervalLeft = nextProgressAt === undefined || nextProgressAt <= now ? noWait : duration.between(now, nextProgressAt)
		const wait = intervalLeft.to('ms') > waitAtLeast.to('ms') ? intervalLeft : waitAtLeast
		progressTimer = setTimeout(() => {
			handOnProgress(line)
		}, wait.to('ms'))
		progressTimer.unref()
	}

	return {
		write(chunk) {
			if (ended) return
			pending += chunk
			// A report held because its chunk ended in `\r` was an ordinary line when this chunk starts with `\n`.
			if (heldProgress !== undefined && pending.startsWith('\n')) {
				const line = heldProgress
				forgetProgress()
				pending = pending.slice(1)
				handOn(line)
			}
			for (let found = lineBreak.exec(pending); found !== null; found = lineBreak.exec(pending)) {
				const line = pending.slice(0, found.index)
				pending = pending.slice(found.index + found[0].length)
				if (found[0] !== '\r') {
					// A line after a report, such as git's `..., done.`, takes its place.
					forgetProgress()
					handOn(line)
					continue
				}
				const endsChunk = pending === ''
				const isDue = nextProgressAt === undefined || new Date() >= nextProgressAt
				if (isDue && !endsChunk) handOnProgress(line)
				else holdProgress(line, endsChunk ? lineBreakWait : noWait)
			}
		},
		end() {
			if (ended) return
			ended = true
			const held = heldProgress
			forgetProgress()
			if (held !== undefined) handOn(held)
			handOn(pending)
			pending = ''
		},
	}
}
