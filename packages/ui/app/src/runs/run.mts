import { choice, component } from '@rooted/components'
import { href, Link } from '@rooted/router'
import { z } from 'zod'
import { read } from '../_shared/api.mts'
import { followStream } from '../_shared/follow-stream.mts'
import { announce, withOwnStream } from '../_shared/live-events.mts'
import { poll } from '../_shared/poll.mts'
import { refresher } from '../_shared/refresher.mts'
import { RunEvent, RunRecord, runPath } from '../_shared/runs.mts'
import { callViews } from '../connector-views/call-views.mts'
import { toolViews } from '../connector-views/load-tool-views.mts'
import { noToolViews } from '../connector-views/tool-views.mts'
import { RunLogRoute } from './_routes.mts'
import { callLog } from './call-log.mts'
import { followBottom } from './follow-bottom.mts'
import { isFinished, oneActionPerRun, runActions, type RunAction } from './run-actions.mts'
import { RunFacts } from './run-facts.mts'
import { runFeed } from './run-feed.mts'
import { RunInput } from './run-input.mts'
import { runLogReader } from './run-log-reader.mts'
import { RunRequestView } from './run-requests.mts'
import { attemptsOf, type Attempt, type Step } from './run-steps.mts'
import { RunUsage } from './run-usage.mts'
import { StepBar, type OpenState } from './step-bar.mts'
import styles from './run.css'

/** Which run the page shows. */
export interface RunPageOptions {
	readonly id: string
}

/** Everything the run page lets a person do to a run. */
const pageActions: readonly RunAction[] = ['stop', 'resume', 'restart', 'archive', 'unarchive']

/**
 * One run: its status, what it waits on with the forms that answer it, and its steps as bars, by
 * attempt. Live: it follows the run's own stream, in place of the engine's (see `withOwnStream`),
 * and fetches the run every `pollInterval` while that stream is down. It reads the run's log every
 * `pollInterval` too, while the run isn't over, for what its running host tool calls say.
 */
export const RunPage = component<RunPageOptions>({
	name: 'run-page',
	styles,
	onMount({ append, element, create, options, signal: abortSignal }) {
		const { id } = options
		const heading = element('h1', {
			textContent: `Run ${id}`,
		})
		const facts = element('div')
		const logLink = element('p', {
			children: create(Link, {
				href: href.for(RunLogRoute, { id }),
				children: 'Show the log',
			}),
		})
		const buttons = element('div', {
			classes: styles.actions,
		})
		const status = element('p', {
			role: 'alert',
		})
		const waiting = element('section', {
			classes: styles.section,
		})
		const steps = element('section', {
			classes: styles.section,
		})
		const input = element('section', {
			classes: styles.section,
			children: create(RunInput, {
				run: id,
			}),
		})
		const usage = element('section', {
			classes: styles.section,
		})
		const tailButton = element('button', {
			type: 'button',
			classes: styles.tail,
			textContent: 'Tail',
			title: 'Scroll to the newest step and keep following it',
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
		append(heading, facts, logLink, buttons, status, input, steps, waiting, usage, tailButton)

		let views = callViews(noToolViews)
		const callLines = callLog()
		const opened = new Map<string, boolean>()
		const open: OpenState = {
			isOpen: (step, otherwise) => opened.get(step) ?? otherwise,
			remember: (step, isOpen) => {
				opened.set(step, isOpen)
			},
		}
		// The request forms stay as they are while the run waits on them, so a refresh doesn't clear what's typed.
		let shownRequests = ''

		const actOneAtATime = oneActionPerRun(element, abortSignal)
		const act = async (record: RunRecord, action: RunAction, label: string) => {
			const answer = await actOneAtATime(record, action, label)
			if (answer === undefined || abortSignal.aborted) return
			status.textContent = answer.ok ? '' : answer.error
		}

		const waitingView = (record: RunRecord): HTMLElement[] => {
			if (record.pending.length === 0) return []
			return [
				element('h2', {
					textContent: 'Waiting on',
				}),
				...record.pending.map((request) =>
					element('div', {
						classes: styles.waiting,
						children: create(RunRequestView, {
							run: id,
							request,
						}),
					}),
				),
			]
		}

		const usageView = (record: RunRecord): HTMLElement[] => {
			const used = record.liveUsage ?? record.usage
			if (used === undefined) return []
			return [
				create(RunUsage, {
					usage: used,
					// A continued run shows its earlier attempts' usage as so far, until its first model call.
					live: !isFinished(record),
				}),
			]
		}

		const barsView = (bars: readonly Step[]): HTMLElement[] =>
			bars.map((step, index) =>
				create(StepBar, {
					step,
					latest: index === bars.length - 1,
					open,
					views,
					callLog: callLines,
				}),
			)

		const stepsView = (attempts: readonly Attempt[]): HTMLElement[] => {
			if (attempts.length === 0)
				return [
					element('p', {
						textContent: 'No steps yet.',
					}),
				]
			const [only] = attempts
			if (attempts.length === 1 && only !== undefined) return barsView(only.steps)
			return attempts.flatMap((attempt, index) => [
				element('h3', {
					textContent: `Attempt ${String(index + 1)}${choice(attempt.current, ', the current one', '')}`,
				}),
				...barsView(attempt.steps),
			])
		}

		const showRecord = (record: RunRecord) => {
			facts.replaceChildren(
				create(RunFacts, {
					record,
				}),
			)
			buttons.replaceChildren(
				...runActions(record, pageActions).map(({ action, label }) =>
					element('button', {
						type: 'button',
						textContent: label,
						on: {
							click() {
								void act(record, action, label)
							},
						},
					}),
				),
			)
			const requests = JSON.stringify(record.pending)
			if (requests !== shownRequests) {
				shownRequests = requests
				waiting.replaceChildren(...waitingView(record))
			}
			usage.replaceChildren(...usageView(record))
		}

		const showSteps = (record: RunRecord, events: readonly RunEvent[]) => {
			steps.replaceChildren(
				element('h2', {
					textContent: 'Steps',
				}),
				...stepsView(attemptsOf(events, record.status)),
			)
		}

		// What the run's stream sent so far, drawn once for each burst of it, with the newest steps in view.
		const feed = runFeed()
		let drawing = false
		const draw = () => {
			if (drawing) return
			drawing = true
			queueMicrotask(() => {
				drawing = false
				const { record, events } = feed.snapshot()
				if (record === undefined || abortSignal.aborted) return
				showRecord(record)
				showSteps(record, events)
				bottom.follow()
			})
		}

		const showViews = async () => {
			views = callViews(await toolViews())
			draw()
		}
		void showViews()

		// While the stream is down: the same, fetched.
		const fetchRun = async () => {
			const started = feed.fetchStarted()
			const [fetchedRecord, fetchedEvents] = await Promise.all([
				read(runPath(id), RunRecord, abortSignal),
				read(`${runPath(id)}/events`, z.array(RunEvent), abortSignal),
			])
			if (abortSignal.aborted) return
			if (!fetchedRecord.ok) {
				status.textContent = fetchedRecord.error
				return
			}
			if (!fetchedEvents.ok) {
				status.textContent = fetchedEvents.error
				return
			}
			if (feed.fetched(started, { record: fetchedRecord.value, events: fetchedEvents.value })) draw()
		}

		// What host tools' calls write to the run's log, for the running calls' bars: only while the run
		// isn't over, since only then has it running calls, and once its record says so.
		const readLog = runLogReader(id, abortSignal)
		poll(async () => {
			const { record } = feed.snapshot()
			if (record === undefined || isFinished(record)) return
			const answer = await readLog()
			if (!answer.ok || abortSignal.aborted) return
			callLines.add(answer.value)
		}, abortSignal)

		const refreshRun = refresher(fetchRun, abortSignal)
		withOwnStream(abortSignal)
		followStream(`/api${runPath(id)}/events`, {
			on: {
				run: (data) => {
					const sent = RunRecord.safeParse(data)
					if (!sent.success) return
					feed.streamedRecord(sent.data)
					draw()
				},
				'run-event': (data) => {
					const sent = RunEvent.safeParse(data)
					if (!sent.success) return
					feed.streamedEvent(sent.data)
					draw()
				},
				'sign-in': (data) => {
					const sent = z.object({ connector: z.string(), site: z.string().optional() }).safeParse(data)
					announce(sent.success ? { kind: 'sign-in', connector: sent.data.connector, site: sent.data.site } : { kind: 'all' })
				},
				building: () => {
					announce({ kind: 'building' })
				},
			},
			connected: () => {
				feed.connected()
				announce({ kind: 'all' })
			},
			whileDown: () => {
				refreshRun()
				announce({ kind: 'all' })
			},
			abortSignal,
		})
	},
})
