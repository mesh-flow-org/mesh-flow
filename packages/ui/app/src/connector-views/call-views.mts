import type { ToolView } from '@mesh-flow/ui/connector'
import { z } from 'zod'
import type { Call } from '../runs/run-steps.mts'
import type { ToolViews } from './tool-views.mts'

/** A connector's view of one call, with what it shows. */
export interface ShownView {
	readonly view: ToolView['view']
	readonly display: unknown
}

/** The connectors' views of a run's calls. */
export interface CallViews {
	/**
	 * The connector's view of `call`, or `undefined` when the generic bar shows it. `id` tells the
	 * run's calls apart. Warns once for a call whose display doesn't fit its view.
	 */
	readonly viewOf: (id: string, call: Call) => ShownView | undefined
	/** Leaves the call `id` to the generic bar from now on, since its view failed. */
	readonly giveUp: (id: string) => void
}

/**
 * The views in `toolViews` for the calls of one run. A call has none when its tool has no view, when
 * it failed or goes on, since a view must never hide an error, and when what its event has doesn't
 * fit the view. A view that can't show a call isn't tried again for it, since the run view draws a
 * call again on every change of the run.
 */
export function callViews(toolViews: ToolViews): CallViews {
	const givenUp = new Set<string>()
	return {
		viewOf(id, call) {
			if (call.status !== 'succeeded' || call.tool === undefined || givenUp.has(id)) return undefined
			const toolView = toolViews.get(call.tool)
			if (toolView === undefined) return undefined
			const checked = checkedDisplay(toolView, call)
			if ('problem' in checked) {
				givenUp.add(id)
				console.warn(`The run view shows a call of ${call.tool} as a generic bar, since its view can't show it. ${checked.problem}`)
				return undefined
			}
			return { view: toolView.view, display: checked.display }
		},
		giveUp(id) {
			givenUp.add(id)
		},
	}
}

/** The call's `display` as the view takes it, or why the view can't show it. A schema may throw too, such as from a `transform`. */
function checkedDisplay(
	toolView: ToolView,
	{ display, displayLeftOut }: Call,
): { readonly display: unknown } | { readonly problem: string } {
	if (displayLeftOut) return { problem: 'Its display was too long for the event, which left it out.' }
	try {
		const checked = toolView.display.safeParse(display)
		return checked.success ? { display: checked.data } : { problem: z.prettifyError(checked.error) }
	} catch (error) {
		return { problem: String(error) }
	}
}
