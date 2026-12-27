import { component } from '@rooted/components'
import { createComponent } from '@rooted/components/elements'
import styles from './lightbox.css'

/** What a light box shows. */
export interface LightboxContent {
	/** Its title, which also names the dialog. */
	readonly heading: string
	/** What it shows under its title. */
	readonly children: readonly (Node | string)[]
}

/** What a light box tells whoever shows it, as an element's `on` does. */
interface LightboxEvents {
	/** Once it closed: by its Close button, Escape, a click beside it, or it leaving the page. */
	readonly closed: () => void
}

/** What a light box shows, and who hears it close. */
interface LightboxOptions extends LightboxContent {
	readonly on: LightboxEvents
}

/** A modal box over a dimmed page, open as soon as it's on the page. */
const Lightbox = component<LightboxOptions>({
	name: 'light-box',
	styles,
	onMount({ append, element, options, signal: abortSignal }) {
		const dialog = element('dialog', {
			classes: styles.lightbox,
			aria: {
				label: options.heading,
			},
			on: {
				close() {
					options.on.closed()
				},
				click(event) {
					// The box's body covers all of it but its border, so this is a click beside it.
					if (event.target === dialog) dialog.close()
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
		// Taking an open dialog off the page doesn't close it: it closes all the same.
		abortSignal.addEventListener(
			'abort',
			() => {
				options.on.closed()
			},
			{ once: true },
		)
		dialog.showModal()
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
		on: {
			closed,
		},
	})
	abortSignal.addEventListener('abort', closed, { once: true })
	document.body.append(lightbox)
	try {
		await promise
	} finally {
		abortSignal.removeEventListener('abort', closed)
		lightbox.remove()
	}
}
