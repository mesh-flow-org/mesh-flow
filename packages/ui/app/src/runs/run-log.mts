import { component } from '@rooted/components'
import { href, Link } from '@rooted/router'
import { read } from '../_shared/api.mts'
import { poll } from '../_shared/poll.mts'
import { RunLogAnswer, runPath, RuntimeOutput, type RunLogLine } from '../_shared/runs.mts'
import { RunRoute } from './_routes.mts'
import { followBottom } from './follow-bottom.mts'
import styles from './run-log.css'

/** Which run's log the page shows. */
export interface RunLogPageOptions {
	readonly id: string
}

/** How close to the bottom of the output box still counts as at its bottom, so it keeps following. */
const outputBottomSlackPx = 24

/** A line of the log as the page shows it: its time, who wrote it, and what. */
function shownLine({ at, source, text }: RunLogLine): string {
	return `${new Date(at).toLocaleTimeString()}  ${source}  ${text}\n`
}

/**
 * One run's log, for seeing what a run does while a step seems to hang: the engine's lines about
 * the run and what its host tools write, such as git's commands and progress, and the end of what
 * the runtime wrote in the sandbox. It asks for each every `pollInterval` while it's open, on its
 * own, so a sandbox that hangs doesn't hold up the log, and stays at the newest line until someone
 * scrolls up.
 */
export const RunLogPage = component<RunLogPageOptions>({
	name: 'run-log-page',
	styles,
	onMount({ append, element, create, options, signal: abortSignal }) {
		const { id } = options
		const status = element('p', {
			role: 'alert',
		})
		const output = element('pre', {
			classes: [styles.log, styles.output],
			hidden: true,
		})
		const outputNote = element('p')
		const log = element('pre', {
			classes: styles.log,
			aria: {
				live: 'polite',
			},
		})
		const noLines = element('p', {
			textContent: 'Nothing in the log yet.',
		})
		const tailButton = element('button', {
			type: 'button',
			classes: styles.tail,
			textContent: 'Tail',
			title: 'Scroll to the newest line and keep following it',
			hidden: true,
			on: {
				click() {
					bottom.tail()
				},
			},
		})
		const bottom = followBottom(abortSignal, (isFollowing) => {
			tailButton.hidden = isFollowing
		})
		append(
			element('h1', {
				textContent: `Log of run ${id}`,
			}),
			element('p', {
				children: create(Link, {
					href: href.for(RunRoute, { id }),
					children: 'Back to the run',
				}),
			}),
			status,
			element('section', {
				classes: styles.section,
				aria: {
					label: 'Sandbox output',
				},
				children: [
					element('h2', {
						textContent: 'Sandbox output',
					}),
					outputNote,
					output,
				],
			}),
			element('section', {
				classes: styles.section,
				aria: {
					label: 'Engine and host tools',
				},
				children: [
					element('h2', {
						textContent: 'Engine and host tools',
					}),
					noLines,
					log,
				],
			}),
			tailButton,
		)

		let cursor = 0
		/** Reads the log from the cursor on, page after page until it has the newest line. */
		const readLog = async () => {
			let more = false
			do {
				const answer = await read(`${runPath(id)}/log?after=${String(cursor)}`, RunLogAnswer, abortSignal)
				if (abortSignal.aborted) return
				if (!answer.ok) {
					status.textContent = answer.error
					return
				}
				status.textContent = ''
				cursor = answer.value.cursor
				more = answer.value.more
				if (answer.value.lines.length === 0) continue
				noLines.hidden = true
				log.append(...answer.value.lines.map(shownLine))
			} while (more)
		}

		let shownOutput: string | undefined
		const readOutput = async () => {
			const answer = await read(`${runPath(id)}/output`, RuntimeOutput, abortSignal)
			if (abortSignal.aborted || !answer.ok) return
			if (answer.value.sandbox === 'not-running') {
				outputNote.textContent = "The run's sandbox isn't running, so there's no output to read now."
				output.hidden = true
				shownOutput = undefined
				return
			}
			if (answer.value.sandbox === 'not-answering') {
				// What was read before stays, as the last the sandbox said.
				outputNote.textContent = `The run's sandbox didn't answer within ${answer.value.within}. It's asked again.`
				return
			}
			const { text } = answer.value
			outputNote.textContent = 'The last lines the runtime wrote to its stdout and stderr, such as what the workflow logs.'
			output.hidden = false
			if (text === shownOutput) return
			shownOutput = text
			const wasAtBottom = output.scrollTop + output.clientHeight >= output.scrollHeight - outputBottomSlackPx
			output.textContent = text === '' ? 'Nothing yet.' : text
			if (wasAtBottom) output.scrollTop = output.scrollHeight
		}

		poll(async () => {
			await readLog()
			bottom.follow()
		}, abortSignal)
		poll(async () => {
			await readOutput()
			bottom.follow()
		}, abortSignal)
	},
})
