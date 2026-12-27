import { component } from '@rooted/components'
import { z } from 'zod'
import { FixForm } from '../_forms/fix-form.mts'
import { read } from '../_shared/api.mts'
import { errorText } from '../_shared/error-text.mts'
import { refresher } from '../_shared/refresher.mts'
import { MissingSetting } from '../_shared/settings.mts'
import { missingPath } from '../_shared/the-app.mts'

/** What the wizard tells whoever shows it, as an element's `on` does. */
interface MissingSettingsEvents {
	/** Once nothing is missing, at once when nothing was: show what comes next. */
	readonly completed: () => void
}

/** Who hears the wizard complete. */
export interface MissingSettingsOptions {
	/** Hears `completed` once nothing is missing. */
	readonly on: MissingSettingsEvents
}

/**
 * The wizard: a form for each setting the app still needs before a run can start, such as a
 * provider key or a token, asked again after each is set.
 */
export const MissingSettings = component<MissingSettingsOptions>({
	name: 'missing-settings',
	onMount({ append, element, create, options, signal: abortSignal }) {
		const { on } = options
		const content = append(element('div'))
		const show = async (): Promise<void> => {
			const missing = await read(missingPath, z.array(MissingSetting), abortSignal)
			if (abortSignal.aborted) return
			if (!missing.ok) {
				content.replaceChildren(errorText(element, missing.error))
				return
			}
			if (missing.value.length === 0) {
				content.replaceChildren()
				on.completed()
				return
			}
			content.replaceChildren(
				element('h2', {
					textContent: 'First, what it still needs',
				}),
				...missing.value.map((setting) =>
					element('section', {
						children: create(FixForm, {
							setting,
							on: {
								completed() {
									refresh()
								},
							},
						}),
					}),
				),
				element('button', {
					type: 'button',
					textContent: 'Check again',
					on: {
						click() {
							refresh()
						},
					},
				}),
			)
		}
		// A Set and a Check again close together run one after the other, so an older answer never shows last.
		const refresh = refresher(show, abortSignal)
		refresh()
	},
})
