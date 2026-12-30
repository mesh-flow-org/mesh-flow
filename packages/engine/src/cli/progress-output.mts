import { duration, type Duration } from '@mesh-flow/duration'
import type { Progress, ProgressListener } from '@mesh-flow/sandbox-image'
import prettyBytes from 'pretty-bytes'

/** What {@link progressOutput} writes to, such as `process.stderr`. */
export interface ProgressStream {
	/** Writes `text` as it is, without a line break of its own. */
	write(text: string): unknown
	/** How wide the terminal is, when it is one. */
	readonly columns?: number
}

/** What {@link progressOutput} writes to, and how. */
export interface ProgressOutputOptions {
	/** Where the log and the progress go. */
	readonly stream: ProgressStream
	/**
	 * Whether the stream is a terminal a line can be drawn again on: a task then shows as a bar that
	 * moves. Otherwise, as in CI, it shows as a line when it starts, one now and then, and one when it's done.
	 */
	readonly interactive: boolean
	/** How often a task that isn't done shows a line where nothing is drawn again. Default: every 10 seconds. */
	readonly lineEvery?: Duration
	/** The clock. Default: the system's. */
	readonly now?: () => Date
}

/** Where the CLI writes what an engine reports: its log, a line at a time, and how far its long tasks have come. */
export interface ProgressOutput {
	/** Writes a line of the log, above the bar when one is drawn. */
	readonly log: (line: string) => void
	/** Shows an update of a long task, as a bar or as a line now and then. */
	readonly progress: ProgressListener
}

/** What a task that isn't done showed so far. */
interface ShownTask {
	readonly startedAt: Date
	readonly latest: Progress
	/** When it next shows a line, where nothing is drawn again. */
	nextLineAt: Date
}

const defaultLineEvery = duration.of('10s')

/**
 * How often the output looks at its tasks on its own: a bar is drawn again, so the time it shows
 * goes on while no update comes, and a task due a line where nothing is drawn again gets it.
 */
const tickEvery = duration.of('1s')

/** How many characters wide the bar itself is, between its brackets. */
const barCharacters = 20

/** A whole task, in percent. */
const wholePercent = 100

/** Moves to the start of the line and clears it, in a terminal. */
const clearLine = '\r\u001B[2K'

/** How much of a task a percentage can show before it's done: a total can be an estimate. */
const mostPercent = 99

/**
 * Writes an engine's log and the progress of its long tasks, such as packing a sandbox image, to a
 * terminal or a CI log. In a terminal, the task that last moved shows as a bar on the last line,
 * drawn again as it moves and below each line of the log, until its last line says how it ended
 * and how long it took. Elsewhere, a task shows as a line when it starts, one every
 * {@link ProgressOutputOptions.lineEvery}, and one when it ends.
 */
export function progressOutput(options: ProgressOutputOptions): ProgressOutput {
	const { stream, interactive } = options
	const lineEvery = options.lineEvery ?? defaultLineEvery
	const now = options.now ?? (() => new Date())
	const shown = new Map<string, ShownTask>()
	let barTask: string | undefined
	let ticker: ReturnType<typeof setInterval> | undefined

	const write = (text: string) => {
		stream.write(text)
	}
	// One short of the width, so a terminal that wraps at its last column doesn't start a new line.
	// A terminal that doesn't say how wide it is has no columns, or 0 of them.
	const fitted = (line: string) => (stream.columns === undefined || stream.columns <= 0 ? line : line.slice(0, stream.columns - 1))
	const drawBar = () => {
		const task = barTask === undefined ? undefined : shown.get(barTask)
		if (task !== undefined) write(`${clearLine}${fitted(barLine(task, now()))}`)
	}
	const clearBar = () => {
		if (barTask !== undefined) write(clearLine)
	}
	const tick = () => {
		if (interactive) {
			drawBar()
			return
		}
		const moment = now()
		for (const task of shown.values()) {
			if (moment < task.nextLineAt) continue
			task.nextLineAt = lineEvery.after(moment)
			write(`${statusLine(task, moment)}\n`)
		}
	}
	const updateTicker = () => {
		if (shown.size > 0 && ticker === undefined) {
			ticker = setInterval(tick, tickEvery.to('ms'))
			// Drawing doesn't keep the process alive: a task that never ends is a bug elsewhere.
			ticker.unref()
		}
		if (shown.size === 0 && ticker !== undefined) {
			clearInterval(ticker)
			ticker = undefined
		}
	}

	const log = (line: string) => {
		clearBar()
		write(`${line}\n`)
		drawBar()
	}

	const progress: ProgressListener = (update) => {
		const moment = now()
		const known = shown.get(update.task)
		if (update.state !== 'running') {
			const startedAt = known?.startedAt ?? moment
			shown.delete(update.task)
			if (interactive) clearBar()
			// The bar goes to the task that still runs and moved last, if there is one.
			if (barTask === update.task) barTask = [...shown.keys()].at(-1)
			write(`${endLine(update, startedAt, moment)}\n`)
			if (interactive) drawBar()
			updateTicker()
			return
		}
		if (known === undefined) {
			shown.set(update.task, { startedAt: moment, latest: update, nextLineAt: lineEvery.after(moment) })
			if (!interactive) write(`${update.task}.\n`)
		} else {
			// Last in the map is the task that moved last.
			shown.delete(update.task)
			shown.set(update.task, { ...known, latest: update })
		}
		if (interactive) {
			barTask = update.task
			drawBar()
		}
		updateTicker()
	}

	return { log, progress }
}

/** A task as a bar: `Packing the root filesystem  [=====>    ]  43%  512 MB of 1.2 GB  12s`. */
function barLine(task: ShownTask, moment: Date): string {
	const { latest } = task
	const elapsed = elapsedText(task.startedAt, moment)
	const percent = percentOf(latest)
	if (percent === undefined) return [latest.task, sizeText(latest), elapsed].filter((part) => part !== '').join('  ')
	const filled = Math.floor((percent / wholePercent) * barCharacters)
	const bar = `${'='.repeat(filled)}${filled < barCharacters ? '>' : ''}`.padEnd(barCharacters, ' ').slice(0, barCharacters)
	return `${latest.task}  [${bar}]  ${String(percent)}%  ${sizeText(latest)}  ${elapsed}`
}

/** A task that isn't done as a line: `Packing the root filesystem: 43%, 512 MB of 1.2 GB, 10s.` */
function statusLine(task: ShownTask, moment: Date): string {
	const { latest } = task
	const percent = percentOf(latest)
	const parts = [percent === undefined ? '' : `${String(percent)}%`, sizeText(latest), elapsedText(task.startedAt, moment)]
	return `${latest.task}: ${parts.filter((part) => part !== '').join(', ')}.`
}

/**
 * A task that ended as a line: `Packing the root filesystem: done, 1.2 GB in 41s.`, or
 * `Packing the root filesystem: stopped after 12s.` when it failed, which the log says more about.
 */
function endLine(update: Progress, startedAt: Date, moment: Date): string {
	const elapsed = elapsedText(startedAt, moment)
	if (update.state === 'failed') return `${update.task}: stopped after ${elapsed}.`
	const size = update.doneBytes > 0 ? `, ${prettyBytes(update.doneBytes)}` : ''
	return `${update.task}: done${size} in ${elapsed}.`
}

/** A task's total, when it's known and the task hasn't passed it: an estimate can be passed. */
function knownTotalBytes({ doneBytes, totalBytes }: Progress): number | undefined {
	return totalBytes === undefined || totalBytes === 0 || doneBytes > totalBytes ? undefined : totalBytes
}

/** How far a task is, as a whole percentage short of done, when its total is known. */
function percentOf(update: Progress): number | undefined {
	const totalBytes = knownTotalBytes(update)
	if (totalBytes === undefined) return undefined
	return Math.min(Math.floor((update.doneBytes / totalBytes) * wholePercent), mostPercent)
}

/** What a task did so far: `512 MB of 1.2 GB`, or `512 MB` without a total, or nothing when it counts no bytes. */
function sizeText(update: Progress): string {
	const { doneBytes } = update
	const totalBytes = knownTotalBytes(update)
	if (totalBytes === undefined) return doneBytes > 0 ? prettyBytes(doneBytes) : ''
	return `${prettyBytes(doneBytes)} of ${prettyBytes(totalBytes)}`
}

/** The whole seconds from `startedAt` to `moment`, such as `1m5s`. */
function elapsedText(startedAt: Date, moment: Date): string {
	const elapsed = duration({ seconds: Math.floor(duration.between(startedAt, moment).to('s')) })
	return elapsed.to('s') === 0 ? '0s' : elapsed.toString()
}
