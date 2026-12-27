import { choice, component, optional } from '@rooted/components'
import { href, Link, navigate } from '@rooted/router'
import { firstPageOf, readMissing } from '../_shared/missing-settings.mts'
import type { DeployedApp } from '../_shared/runs.mts'
import { watchSettings } from '../_shared/settings-changes.mts'
import type { MissingSetting } from '../_shared/settings.mts'
import { readTheApp } from '../_shared/the-app.mts'
import { settingsRoutes } from '../settings/settings-pages.mts'
import { NewRunRoute, StartRoute } from './_routes.mts'
import styles from './runs-start.css'
import { userTriggersOf } from './user-triggers.mts'

/**
 * Above the runs: a bar when the app still needs settings before a run can start, which links to
 * the settings page of the first of them, and when the app has a trigger a person starts, a button
 * to start a new run, off while a setting is missing. Nothing while the engine is down.
 */
export const RunsStart = component({
	name: 'runs-start',
	styles,
	onMount({ append, element, create, signal: abortSignal }) {
		const missingSlot = append(element('div'))
		const newRunSlot = append(element('div'))

		const missingBar = (missing: readonly MissingSetting[]) =>
			element('p', {
				classes: styles.bar,
				role: 'status',
				children: [
					`The app still needs ${String(missing.length)} ${choice(missing.length === 1, 'setting', 'settings')} before a run can start. `,
					create(Link, {
						href: href.for(settingsRoutes[firstPageOf(missing)]),
						children: 'Set them up',
					}),
				],
			})

		const showNewRun = (app: DeployedApp | undefined, missing: readonly MissingSetting[]) => {
			const [only, ...others] = userTriggersOf(app)
			if (only === undefined) {
				newRunSlot.replaceChildren()
				return
			}
			const start = choice(others.length === 0, href.for(StartRoute, { trigger: only.id }), href.for(NewRunRoute))
			// A run can't start while the app still needs a setting, such as a provider's key: the trigger refuses it.
			const canStart = missing.length === 0
			newRunSlot.replaceChildren(
				element('p', {
					classes: styles.newRun,
					children: [
						element('button', {
							type: 'button',
							textContent: 'New run',
							disabled: !canStart,
							on: {
								click() {
									navigate(start)
								},
							},
						}),
						optional(
							!canStart,
							element('span', {
								classes: styles.muted,
								textContent: 'Set up what the app still needs first.',
							}),
						),
					],
				}),
			)
		}

		// The engine answers, but not what the app needs, such as when a connector's check fails: New run
		// stays on, since the trigger checks again, and the bar says why the page can't tell.
		const uncheckedBar = (error: string) =>
			element('p', {
				classes: styles.bar,
				role: 'status',
				textContent: `Can't tell what the app still needs: ${error}`,
			})

		const showMissing = (missing: readonly MissingSetting[]) => {
			if (missing.length === 0) {
				missingSlot.replaceChildren()
				return
			}
			missingSlot.replaceChildren(missingBar(missing))
		}

		// Both read first and show together, so the bar never comes in below the link a moment later.
		const show = async () => {
			const [theApp, missing] = await Promise.all([readTheApp(abortSignal), readMissing(abortSignal)])
			if (abortSignal.aborted) return
			// None while the engine can't say: the engine banner says it's down.
			const needed = missing.ok ? missing.value : []
			showNewRun(theApp.ok ? theApp.value : undefined, needed)
			if (theApp.ok && !missing.ok) {
				missingSlot.replaceChildren(uncheckedBar(missing.error))
				return
			}
			showMissing(needed)
		}

		// A deploy sends no change: it shows on a reconnect, a reload, or the tab coming back into view.
		watchSettings(show, abortSignal)
	},
})
