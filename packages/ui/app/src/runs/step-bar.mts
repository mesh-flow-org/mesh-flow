import { choice, component, cssClass, type CssClass } from '@rooted/components'
import type { RunLogLine } from '../_shared/runs.mts'
import { shownClockTime, shownTime } from '../_shared/shown-time.mts'
import type { CallViews } from '../connector-views/call-views.mts'
import { CaptionedView } from '../connector-views/captioned-view.mts'
import type { CallLog } from './call-log.mts'
import { statusLabel } from './run-labels.mts'
import type { Call, Step, StreamItem } from './run-steps.mts'
import styles from './step-bar.css'

/** Which bars and chips are open, kept across refreshes of the run, so a change doesn't close what someone opened. */
export interface OpenState {
	/** Whether `id` is open: as someone left it, or else `otherwise`. */
	readonly isOpen: (id: string, otherwise: boolean) => boolean
	/** Keeps whether `id` is open, as someone just left it. */
	readonly remember: (id: string, open: boolean) => void
}

/** The step a bar shows, and how its bars are kept open. */
export interface StepBarOptions {
	readonly step: Step
	/** Open unless someone closed it: the latest step. Running and failed steps are open too. */
	readonly latest: boolean
	readonly open: OpenState
	/** The views the installed connectors ship for calls. */
	readonly views: CallViews
	/** What host tools' calls write to the run's log: a running call's bar shows the newest line. */
	readonly callLog: CallLog
}

/**
 * One step of a run as a bar: its title and status, and opened, what it did. A tool call shows its
 * input and result, an agent its text with its calls as chips that open their input and result, a
 * group its own steps as bars. Closed but for the latest, running and failed ones, so a long run
 * reads as a list of what happened.
 *
 * When a call's connector ships a view for it, that view shows instead of the bar, always in full,
 * with only the call's title and time above it.
 *
 * While a tool's call from code runs, its bar shows the newest line the call wrote to the run's log
 * under its input, such as git's progress on a clone, so a call that takes long shows what it's
 * doing. An agent's calls, as chips, don't.
 */
export const StepBar = component<StepBarOptions>({
	name: 'step-bar',
	styles,
	onMount({ append, element, create, options, signal: abortSignal }) {
		const { step, latest, open, views, callLog } = options

		const detail = (label: string, value: unknown) =>
			value === undefined
				? undefined
				: element('pre', {
						classes: styles.detail,
						textContent: `${label}\n${typeof value === 'string' ? value : JSON.stringify(value, undefined, 2)}`,
					})

		// A running call from code says what it's doing, from the newest line it wrote to the run's log.
		const statusOf = () => {
			if (step.kind !== 'tool' || step.status !== 'running') return undefined
			const line = element('pre', {
				classes: styles.detail,
			})
			const showLatest = (logged: RunLogLine | undefined) => {
				line.hidden = logged === undefined
				line.textContent = logged === undefined ? '' : `Status\n${shownClockTime(logged.at)}  ${logged.text}`
			}
			showLatest(callLog.latest(step.id))
			callLog.onLine(step.id, showLatest, abortSignal)
			return line
		}
		const statusLine = statusOf()

		const callDetails = (call: Call | undefined, status?: HTMLElement) => {
			if (call === undefined) return []
			return [detail('Input', call.input), status, detail('Result', call.result), detail('Error', call.error)].filter(
				(shownDetail) => shownDetail !== undefined,
			)
		}

		const remembered = (id: string, otherwise: boolean, classes: CssClass[], children: HTMLElement[]) => {
			const details = element('details', {
				classes,
				open: open.isOpen(id, otherwise),
				children,
				on: {
					toggle() {
						// A bar drawn open fires a toggle too: only a change from how it was drawn is someone's doing.
						if (details.open !== open.isOpen(id, otherwise)) open.remember(id, details.open)
					},
				},
			})
			return details
		}

		const chip = (call: Call, id: string) => {
			const genericChip = () => {
				const label = `${call.title} · ${statusLabel(call.status)}`
				const details = callDetails(call)
				// With nothing to open, a chip is only its label.
				if (details.length === 0)
					return element('span', {
						classes: [styles.chip, styles.label],
						textContent: label,
					})
				return remembered(
					id,
					false,
					[styles.chip],
					[
						element('summary', {
							classes: styles.label,
							textContent: label,
						}),
						...details,
					],
				)
			}
			const shown = views.viewOf(id, call)
			if (shown === undefined) return genericChip()
			const view = create(CaptionedView, {
				shown,
				title: call.title,
				on: {
					failed() {
						views.giveUp(id)
						view.replaceWith(genericChip())
					},
				},
			})
			return view
		}

		const streamItem = (item: StreamItem, index: number) => {
			if (item.kind === 'text')
				return element('p', {
					classes: styles.text,
					textContent: item.text,
				})
			if (item.kind === 'note')
				return element('p', {
					classes: styles.note,
					textContent: item.text,
				})
			return chip(item.call, `${step.id}/${String(index)}`)
		}

		const innerBars = () =>
			step.steps.map((inner, index) =>
				create(StepBar, {
					step: inner,
					latest: index === step.steps.length - 1,
					open,
					views,
					callLog,
				}),
			)

		// A poll's bar is a wait to the reader, whatever it looked at.
		const shownKind = choice(step.kind === 'poll', 'wait', step.kind)
		const genericBar = () => {
			const barClasses = [styles.bar, cssClass(step.status === 'failed', styles.failed)]
			const headingParts = [
				element('span', {
					classes: styles.title,
					textContent: step.title,
				}),
				element('span', {
					classes: styles.meta,
					textContent: `${shownKind} · ${statusLabel(step.status)} · ${shownTime(step.at)}`,
				}),
			]
			const body = [...callDetails(step.call, statusLine), ...step.stream.map(streamItem), ...innerBars()]
			// With nothing to open, such as a note, a bar is only its heading.
			if (body.length === 0)
				return element('div', {
					classes: barClasses,
					children: [
						element('div', {
							classes: styles.heading,
							children: headingParts,
						}),
					],
				})
			return remembered(step.id, latest || step.status === 'running' || step.status === 'failed', barClasses, [
				element('summary', {
					classes: styles.heading,
					children: headingParts,
				}),
				element('div', {
					classes: styles.body,
					children: body,
				}),
			])
		}

		const shown = step.call === undefined ? undefined : views.viewOf(step.id, step.call)
		if (shown === undefined) {
			append(genericBar())
			return
		}
		const view = element('div', {
			children: [
				create(CaptionedView, {
					shown,
					title: step.title,
					time: shownTime(step.at),
					on: {
						failed() {
							views.giveUp(step.id)
							view.replaceWith(genericBar())
						},
					},
				}),
				statusLine,
				...innerBars(),
			],
		})
		append(view)
	},
})
