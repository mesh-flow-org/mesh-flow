import { component } from '@rooted/components'
import type { ShownView } from './call-views.mts'
import { ConnectorView } from './connector-view.mts'
import styles from './captioned-view.css'

/** A connector's view of a call, and the plain text above it that says what the call was. */
export interface CaptionedViewOptions {
	readonly shown: ShownView
	readonly title: string
	/** When the call started. An agent's calls show none. */
	readonly time?: string
	readonly on: {
		/** The view threw, so something else has to show the call. */
		readonly failed: () => void
	}
}

/** A call through its connector's view, always in full: only its title and time above it, and no frame around it. */
export const CaptionedView = component<CaptionedViewOptions>({
	name: 'captioned-view',
	styles,
	onMount({ append, element, create, options }) {
		const { shown, title, time, on } = options
		append(
			element('div', {
				classes: styles.view,
				children: [
					element('div', {
						classes: styles.caption,
						children: [
							element('span', {
								classes: styles.title,
								textContent: title,
							}),
							time === undefined
								? undefined
								: element('span', {
										textContent: time,
									}),
						],
					}),
					create(ConnectorView, {
						shown,
						on,
					}),
				],
			}),
		)
	},
})
