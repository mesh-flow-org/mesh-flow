import { onChange } from './live-events.mts'
import { forgetMissing } from './missing-settings.mts'
import { pageLifetime } from './page-lifetime.mts'
import { refresher } from './refresher.mts'

const listeners = new Set<() => void>()

/**
 * Calls `listener` whenever this page changed a setting, such as a credential, until `abortSignal`
 * aborts. The engine sends no change for those, so what shows what's missing listens here too.
 */
export function onSettingsChange(listener: () => void, abortSignal: AbortSignal): void {
	if (abortSignal.aborted) return
	// The same function twice is two listeners.
	const own = () => {
		listener()
	}
	listeners.add(own)
	abortSignal.addEventListener(
		'abort',
		() => {
			listeners.delete(own)
		},
		{ once: true },
	)
}

/** Tells every listener that this page changed a setting, after which what's missing is read afresh. */
export function settingsChanged(): void {
	forgetMissing()
	for (const listener of listeners) listener()
}

// An engine change makes what's missing read afresh too: this listener comes before any part of a
// page, since this module loads before one mounts, and lives as long as the page.
onChange((change) => {
	if (change.kind !== 'run') forgetMissing()
}, pageLifetime)

/**
 * Runs `show` now and again whenever the settings may have changed, until `abortSignal` aborts: a
 * change from the engine other than a run's, a change on this page, and the tab coming back into
 * view, since a setting set from the command line or another tab sends no change. One `show` at a
 * time, as `refresher` runs it.
 *
 * ```ts
 * watchSettings(async () => {
 * 	showCounts(await readMissing(abortSignal))
 * }, abortSignal)
 * ```
 */
export function watchSettings(show: () => Promise<void>, abortSignal: AbortSignal): void {
	const refresh = refresher(show, abortSignal)
	onChange((change) => {
		if (change.kind !== 'run') refresh()
	}, abortSignal)
	onSettingsChange(refresh, abortSignal)
	// Not on the window's focus too: coming back to a tab fires both, which would refresh twice.
	document.addEventListener(
		'visibilitychange',
		() => {
			if (document.visibilityState === 'visible') refresh()
		},
		{ signal: abortSignal },
	)
	refresh()
}
