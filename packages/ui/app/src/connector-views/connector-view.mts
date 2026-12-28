import { component } from '@rooted/components'
import type { ShownView } from './shown-view.mts'

/** A connector's view, and what to show instead when it throws. */
export interface ConnectorViewOptions {
	readonly shown: ShownView
	readonly instead: () => HTMLElement[]
}

/**
 * Shows a call through its connector's view. It runs the view's mount itself rather than creating the
 * view, since rooted logs an error in a mount and leaves the element empty, and here the generic
 * details have to take its place.
 */
export const ConnectorView = component<ConnectorViewOptions>({
	name: 'connector-view',
	async onMount(context) {
		const { shown, instead } = context.options
		const viewContext = { ...context, options: { display: shown.display } }
		try {
			await shown.view.onMount.call(viewContext, viewContext)
		} catch (error) {
			console.error(`The view ${shown.view.name} failed`, error)
			context.replace(...instead())
		}
	},
})
