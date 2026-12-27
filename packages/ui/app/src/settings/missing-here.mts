import { component } from '@rooted/components'
import { onChange } from '../_shared/live-events.mts'
import { onSettingsChange, readMissing, settingsPageOf, type SettingsPageKind } from '../_shared/missing-settings.mts'
import { refresher } from '../_shared/refresher.mts'
import styles from './settings.css'

/** Which settings page this is. */
export interface MissingHereOptions {
	readonly page: SettingsPageKind
}

/**
 * On a settings page, the settings the app still needs that this page is about, marked, each with
 * what to do: nothing when it needs none of them. Kept up to date.
 */
export const MissingHere = component<MissingHereOptions>({
	name: 'missing-here',
	styles,
	onMount({ append, element, options, signal: abortSignal }) {
		const box = append(
			element('section', {
				classes: styles.needed,
				role: 'status',
				hidden: true,
			}),
		)

		const show = async () => {
			const missing = await readMissing(abortSignal)
			if (abortSignal.aborted) return
			const here = missing.ok ? missing.value.filter((setting) => settingsPageOf(setting) === options.page) : []
			box.hidden = here.length === 0
			box.replaceChildren(
				element('p', {
					textContent: 'The app still needs these before a run can start:',
				}),
				element('ul', {
					children: here.map(({ message }) =>
						element('li', {
							textContent: message,
						}),
					),
				}),
			)
		}

		const refresh = refresher(show, abortSignal)
		onChange((change) => {
			if (change.kind !== 'run') refresh()
		}, abortSignal)
		onSettingsChange(refresh, abortSignal)
		refresh()
	},
})
