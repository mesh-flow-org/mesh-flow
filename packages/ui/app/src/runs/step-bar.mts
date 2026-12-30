import { choice, component, cssClass, type CssClass } from '@rooted/components'
import { shownTime } from '../_shared/shown-time.mts'
import type { CallViews } from '../connector-views/call-views.mts'
import { CaptionedView } from '../connector-views/captioned-view.mts'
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
	/** Open unless someone closed it: the latest step. Failed steps are open too. */
	readonly latest: boolean
	readonly open: OpenState
	/** The views the installed connectors ship for calls. */
	readonly views: CallViews
}

/**
 * One step of a run as a bar: its title and status, and opened, what it did. A tool call shows its
 * input and result, an agent its text with its calls as chips that open their input and result, a
 * group its own steps as bars. Closed but for the latest and failed ones, so a long run reads as a
 * list of what happened.
 *
 * When a call's connector ships a view for it, that view shows instead of the bar, always in full,
 * with only the call's title and time above it.
 */
export const StepBar = component<StepBarOptions>({
	name: 'step-bar',
	styles,
	onMount({ append, element, create, options }) {
		const { step, latest, open, views } = options

		const detail = (label: string, value: unknown) =>
			value === undefined
				? undefined
				: element('pre', {
						classes: styles.detail,
						textContent: `${label}\n${typeof value === 'string' ? value : JSON.stringify(value, undefined, 2)}`,
					})

		const callDetails = (call: Call | undefined) => {
			if (call === undefined) return []
			return [detail('Input', call.input), detail('Result', call.result), detail('Error', call.error)]
		}

		const remembered = (id: string, otherwise: boolean, classes: CssClass[], children: (HTMLElement | undefined)[]) => {
			const details = element('details', {
				classes,
				open: open.isOpen(id, otherwise),
				children,
				on: {
					toggle() {
						open.remember(id, details.open)
					},
				},
			})
			return details
		}

		const chip = (call: Call, id: string) => {
			const genericChip = () => {
				const label = `${call.title} · ${statusLabel(call.status)}`
				const details = callDetails(call).filter((shownDetail) => shownDetail !== undefined)
				// With nothing to open, a chip is only its label.
				if (details.length === 0)
					return element('span', {
						classes: [styles.chip, styles.plain],
						textContent: label,
					})
				return remembered(
					id,
					false,
					[styles.chip],
					[
						element('summary', {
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
				}),
			)

		// A poll's bar is a wait to the reader, whatever it looked at.
		const shownKind = choice(step.kind === 'poll', 'wait', step.kind)
		const genericBar = () => {
			const barClasses = [styles.bar, cssClass(step.status === 'failed', styles.failed)]
			const heading = () => [
				element('span', {
					classes: styles.title,
					textContent: step.title,
				}),
				element('span', {
					classes: styles.meta,
					textContent: `${shownKind} · ${statusLabel(step.status)} · ${shownTime(step.at)}`,
				}),
			]
			const body = [...callDetails(step.call), ...step.stream.map(streamItem), ...innerBars()].filter((bodyPart) => bodyPart !== undefined)
			// With nothing to open, such as a note, a bar is only its heading.
			if (body.length === 0)
				return element('div', {
					classes: barClasses,
					children: [
						element('div', {
							classes: styles.heading,
							children: heading(),
						}),
					],
				})
			return remembered(step.id, latest || step.status === 'failed', barClasses, [
				element('summary', {
					classes: styles.heading,
					children: heading(),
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
				...innerBars(),
			],
		})
		append(view)
	},
})
