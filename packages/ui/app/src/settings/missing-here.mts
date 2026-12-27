import { component } from '@rooted/components'
import { readMissing, settingsPageOf, type SettingsPageKind } from '../_shared/missing-settings.mts'
import { watchSettings } from '../_shared/settings-changes.mts'
import styles from './settings.css'

/** What `MissingHere` lists the settings of. */
export interface MissingHereOptions {
	/** Which settings page this is. */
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
				classes: styles.neededBox,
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

		watchSettings(show, abortSignal)
	},
})
