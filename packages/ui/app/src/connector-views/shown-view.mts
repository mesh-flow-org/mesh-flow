import type { ToolView } from '@mesh-flow/ui/connector'
import type { Call } from '../runs/run-steps.mts'
import type { ToolViews } from './tool-views.mts'

/** A connector's view of one call, with what it shows. */
export interface ShownView {
	readonly view: ToolView['view']
	readonly display: unknown
}

/**
 * The connector's view of `call`, or `undefined` when it shows as its input and result: its tool has
 * no view, what the event has doesn't fit the view, or the call failed or goes on, since a view must
 * never hide an error.
 */
export function shownViewOf(call: Call, views: ToolViews): ShownView | undefined {
	if (call.status !== 'succeeded' || call.tool === undefined) return undefined
	const toolView = views.get(call.tool)
	const checked = toolView?.display.safeParse(call.display)
	if (toolView === undefined || checked?.success !== true) return undefined
	return { view: toolView.view, display: checked.data }
}
