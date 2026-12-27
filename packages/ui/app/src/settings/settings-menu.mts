import { choice, component } from '@rooted/components'
import { href, Link } from '@rooted/router'
import { onChange } from '../_shared/live-events.mts'
import { onSettingsChange, readMissing, settingsPageOf } from '../_shared/missing-settings.mts'
import { refresher } from '../_shared/refresher.mts'
import type { MissingSetting } from '../_shared/settings.mts'
import { settingsPages, settingsRoutes } from './settings-pages.mts'
import styles from './settings.css'

/** Links between the settings pages, each with how many settings the app still needs from it. */
export const SettingsMenu = component({
	name: 'settings-menu',
	styles,
	onMount({ append, element, create, signal: abortSignal }) {
		const counts = new Map(
			settingsPages.map(({ kind }) => [
				kind,
				element('span', {
					classes: styles.missingCount,
				}),
			]),
		)

		const showCounts = (missing: readonly MissingSetting[]) => {
			for (const [kind, count] of counts) {
				const needed = missing.filter((setting) => settingsPageOf(setting) === kind).length
				count.textContent = choice(needed === 0, '', `${String(needed)} missing`)
			}
		}

		const show = async () => {
			const missing = await readMissing(abortSignal)
			if (abortSignal.aborted) return
			showCounts(missing.ok ? missing.value : [])
		}

		append(
			element('nav', {
				classes: styles.menu,
				aria: {
					label: 'Settings',
				},
				children: settingsPages.map(({ kind, label }) =>
					create(Link, {
						href: href.for(settingsRoutes[kind]),
						children: [label, counts.get(kind) ?? ''],
					}),
				),
			}),
		)
		const refresh = refresher(show, abortSignal)
		onChange((change) => {
			if (change.kind !== 'run') refresh()
		}, abortSignal)
		onSettingsChange(refresh, abortSignal)
		refresh()
	},
})
