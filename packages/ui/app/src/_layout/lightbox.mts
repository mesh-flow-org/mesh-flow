import { component } from '@rooted/components'
import { createComponent } from '@rooted/components/elements'
import styles from './lightbox.css'

/** What a light box shows. */
export interface LightboxContent {
	/** Its title, which also names the dialog. */
	readonly heading: string
	/** What it shows under its title; `undefined`, as `optional` gives, shows nothing. */
	readonly children: readonly (Node | string | undefined)[]
}

/** What a light box tells whoever shows it, as an element's `on` does. */
interface LightboxEvents {
	/** Once it closed: by its Close button, Escape, a click beside it, its `until` signal, or it leaving the page. */
	readonly closed: () => void
}

/** What a light box shows, when it closes by itself, and who hears it close. */
interface LightboxOptions extends LightboxContent {
	/** Closes it once it aborts, as its Close button would, so focus goes back where it was. */
	readonly until: AbortSignal
	/** Hears `closed` once it closed, however that came about. */
	readonly on: LightboxEvents
}

/** A modal box over a dimmed page, open as soon as it's on the page. */
const Lightbox = component<LightboxOptions>({
	name: 'light-box',
	styles,
	onMount({ append, element, options, signal: abortSignal }) {
		// A click beside the box closes it only when it also started there: a drag that selects a field's
		// text and lets go beside the box ends in a click on the dialog too.
		let isPressedBeside = false
		const dialog = element('dialog', {
			classes: styles.lightbox,
			aria: {
				label: options.heading,
			},
			on: {
				close() {
					options.on.closed()
				},
				pointerdown(event) {
					// The box's body covers all of it but its border, so this is a press beside it.
					isPressedBeside = event.target === dialog
				},
				click(event) {
					if (isPressedBeside && event.target === dialog) dialog.close()
				},
			},
			children: [
				element('div', {
					classes: styles.header,
					children: [
						element('h2', {
							classes: styles.heading,
							textContent: options.heading,
						}),
						element('button', {
							type: 'button',
							textContent: 'Close',
							on: {
								click() {
									dialog.close()
								},
							},
						}),
					],
				}),
				element('div', {
					classes: styles.body,
					children: [...options.children],
				}),
			],
		})
		append(dialog)
		// Taking an open dialog off the page doesn't close it, nor give focus back: it counts as closed.
		abortSignal.addEventListener(
			'abort',
			() => {
				options.on.closed()
			},
			{ once: true },
		)
		dialog.showModal()
		options.until.addEventListener(
			'abort',
			() => {
				dialog.close()
			},
			{ once: true, signal: abortSignal },
		)
	},
})

/**
 * Shows `content` in a light box over the page until the person closes it or `abortSignal` aborts,
 * which takes it away: pass the page's `abortSignal`, so leaving the page closes it, or one that aborts
 * once what it shows is over. It's put at the end of the document, which no page redraws.
 *
 * ```ts
 * await showLightbox({
 * 	heading: 'Read issue',
 * 	children: [inputDetail],
 * }, abortSignal)
 * ```
 */
export async function showLightbox(content: LightboxContent, abortSignal: AbortSignal): Promise<void> {
	if (abortSignal.aborted) return
	const { promise, resolve } = Promise.withResolvers<undefined>()
	const closed = () => {
		resolve(undefined)
	}
	const lightbox = createComponent(Lightbox, {
		...content,
		until: abortSignal,
		on: {
			closed,
		},
	})
	document.body.append(lightbox)
	try {
		await promise
	} finally {
		lightbox.remove()
	}
}
