import { component } from '@rooted/components'
import type { ShownView } from './call-views.mts'

/** A connector's view, and what to do when it can't show the call. */
export interface ConnectorViewOptions {
	readonly shown: ShownView
	readonly on: {
		/** The view threw, so something else has to show the call. */
		readonly failed: () => void
	}
}

/**
 * Shows a call through its connector's view. It runs the view's mount itself rather than creating the
 * view, since rooted logs an error in a mount and leaves the element empty, and here the generic
 * bar has to take its place.
 */
export const ConnectorView = component<ConnectorViewOptions>({
	name: 'connector-view',
	async onMount(context) {
		const { shown, on } = context.options
		const viewContext = { ...context, options: { display: shown.display } }
		try {
			await shown.view.onMount.call(viewContext, viewContext)
		} catch (error) {
			// A redraw of the run takes the view off the page. A view that stops its work because of that
			// didn't fail.
			if (context.signal.aborted) return
			console.error(`The view ${shown.view.name} failed`, error)
			on.failed()
		}
	},
})
