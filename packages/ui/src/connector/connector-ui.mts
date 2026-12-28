import type { Component } from '@rooted/components'
import { z } from 'zod'

/** What a tool's view is mounted with. */
export interface ToolViewOptions<Display> {
	/** What the tool's `display` gave for the call, checked against the view's schema. */
	readonly display: Display
}

/** How the run view shows the calls of one tool. */
export interface ToolView<Display extends z.ZodType = z.ZodType> {
	/** What the view takes of the event's `display`. An event that doesn't fit gets the generic bar. */
	readonly display: Display
	/**
	 * The view's CSS. The page adds it once, for the whole page, so keep every rule under one class
	 * named after the connector and the view, such as `.atlassian-issue-card`.
	 */
	readonly styles: string
	/** The rooted component that shows a call, in place of its bar. It gets the full width. */
	readonly view: Component<ToolViewOptions<z.output<Display>>>
}

/** A connector's views, by the name of the tool whose calls they show. */
export type ConnectorUi = Readonly<Record<string, ToolView>>

/**
 * What {@link connectorUi} checks of a view. The schema and the component may come from another copy
 * of zod or rooted, so this looks at their shape instead of using `instanceof`.
 */
const ToolViewShape = z.object({
	display: z.custom<z.ZodType>((value) => typeof value === 'object' && value !== null && 'safeParse' in value, 'has to be a zod schema'),
	styles: z.string(),
	view: z.custom<ToolView['view']>(
		(value) => typeof value === 'object' && value !== null && 'onMount' in value,
		'has to be a rooted component',
	),
})

/**
 * A connector's own views of its tool calls in the run view. Export it as `ui` from the package's
 * `./ui` entry point. A key is a tool's name, and its view gets what that tool's `display` gave. A
 * tool without a view, a failed call, and a view that throws show the generic bar.
 *
 * @throws When a view isn't a schema, CSS and a component.
 *
 * @example
 * ```ts
 * import { connectorUi } from '@mesh-flow/ui/connector'
 * import styles from './issue-card.css?inline'
 * import { IssueCard } from './issue-card.mts'
 * import { ShownIssue } from './shown-issue.mts'
 *
 * export const ui = connectorUi({
 * 	jiraIssue: {
 * 		display: ShownIssue,
 * 		styles,
 * 		view: IssueCard,
 * 	},
 * })
 * ```
 */
export function connectorUi<Displays extends Record<string, z.ZodType>>(views: {
	readonly [Tool in keyof Displays]: ToolView<Displays[Tool]>
}): ConnectorUi {
	const checked = z.record(z.string(), ToolViewShape).safeParse(views)
	if (!checked.success) throw new Error(`These aren't a connector's views:\n${z.prettifyError(checked.error)}`)
	return Object.freeze(checked.data)
}
