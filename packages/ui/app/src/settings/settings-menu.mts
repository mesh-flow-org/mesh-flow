import { choice, component } from '@rooted/components'
import { href, Link } from '@rooted/router'
import { readMissing, settingsPageOf } from '../_shared/missing-settings.mts'
import { watchSettings } from '../_shared/settings-changes.mts'
import { settingsPages, settingsRoutes } from './settings-pages.mts'
import styles from './settings.css'

/** Links between the settings pages, each with how many settings the app still needs from it. */
export const SettingsMenu = component({
	name: 'settings-menu',
	styles,
	onMount({ append, element, create, signal: abortSignal }) {
		const entries = settingsPages.map((page) => ({
			page,
			count: element('span', {
				classes: styles.missingCount,
			}),
		}))

		append(
			element('nav', {
				classes: styles.menu,
				aria: {
					label: 'Settings',
				},
				children: entries.map(({ page, count }) =>
					create(Link, {
						href: href.for(settingsRoutes[page.kind]),
						children: [page.label, count],
					}),
				),
			}),
		)
		watchSettings(async () => {
			const missing = await readMissing(abortSignal)
			if (abortSignal.aborted) return
			for (const { page, count } of entries) {
				const needed = missing.ok ? missing.value.filter((setting) => settingsPageOf(setting) === page.kind).length : 0
				count.textContent = choice(needed === 0, '', `${String(needed)} missing`)
			}
		}, abortSignal)
	},
})
