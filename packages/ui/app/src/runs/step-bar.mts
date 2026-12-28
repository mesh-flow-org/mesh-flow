import { choice, component, cssClass, type CssClass } from '@rooted/components'
import { shownTime } from '../_shared/shown-time.mts'
import { ConnectorView } from '../connector-views/connector-view.mts'
import { shownViewOf, type ShownView } from '../connector-views/shown-view.mts'
import type { ToolViews } from '../connector-views/tool-views.mts'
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
	/** The views the installed connectors ship. */
	readonly views: ToolViews
}

/**
 * One step of a run as a bar: its title and status, and opened, what it did. A tool call shows its
 * input and result, an agent its text with its calls as chips that open their input and result, a
 * group its own steps as bars. Closed but for the latest and failed ones, so a long run reads as a
 * list of what happened.
 *
 * A call its connector has a view for shows that instead of its input and result, always in full.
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

		const callDetails = (call: Call | undefined): HTMLElement[] => {
			if (call === undefined) return []
			return [detail('Input', call.input), detail('Result', call.result), detail('Error', call.error)].filter(
				(shown) => shown !== undefined,
			)
		}

		const connectorView = (call: Call, shown: ShownView) =>
			create(ConnectorView, {
				shown,
				instead: () => callDetails(call),
			})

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
			const heading = `${call.title} · ${statusLabel(call.status)}`
			const shown = shownViewOf(call, views)
			if (shown !== undefined)
				return element('div', {
					classes: styles.bar,
					children: [
						element('div', {
							classes: styles.header,
							textContent: heading,
						}),
						element('div', {
							classes: styles.body,
							children: connectorView(call, shown),
						}),
					],
				})
			return remembered(
				id,
				false,
				[styles.chip],
				[
					element('summary', {
						textContent: heading,
					}),
					...callDetails(call),
				],
			)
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

		// A poll's bar is a wait to the reader, whatever it looked at.
		const shownKind = choice(step.kind === 'poll', 'wait', step.kind)
		const shown = step.call === undefined ? undefined : shownViewOf(step.call, views)
		const body = element('div', {
			classes: styles.body,
			children: [
				...(step.call !== undefined && shown !== undefined ? [connectorView(step.call, shown)] : callDetails(step.call)),
				...step.stream.map(streamItem),
				...step.steps.map((inner, index) =>
					create(StepBar, {
						step: inner,
						latest: index === step.steps.length - 1,
						open,
						views,
					}),
				),
			],
		})

		const heading = [
			element('span', {
				classes: styles.title,
				textContent: step.title,
			}),
			element('span', {
				classes: styles.meta,
				textContent: `${shownKind} · ${statusLabel(step.status)} · ${shownTime(step.at)}`,
			}),
		]
		if (shown !== undefined) {
			append(
				element('div', {
					classes: styles.bar,
					children: [
						element('div', {
							classes: styles.header,
							children: heading,
						}),
						body,
					],
				}),
			)
			return
		}
		append(
			remembered(
				step.id,
				latest || step.status === 'failed',
				[styles.bar, cssClass(step.status === 'failed', styles.failed)],
				[
					element('summary', {
						classes: styles.header,
						children: heading,
					}),
					body,
				],
			),
		)
	},
})
