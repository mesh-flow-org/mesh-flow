import { z } from 'zod'
import { read, type Answer } from './api.mts'
import { MissingSetting, providerCredential } from './settings.mts'
import { missingPath, readTheApp } from './the-app.mts'

/** The settings page that sets a missing setting. */
export type SettingsPageKind = 'credentials' | 'connectors' | 'providers'

/** The settings pages, in the order a link to what's missing picks them. */
export const settingsPageOrder: readonly SettingsPageKind[] = ['credentials', 'connectors', 'providers']

/**
 * Which page sets `setting`: a provider's key or a credential on the credentials page, a connector
 * on the connectors page, and anything else, such as a model no provider offers, on the providers
 * page, which shows the config it's a change to.
 */
export function settingsPageOf({ fix }: MissingSetting): SettingsPageKind {
	if (fix.kind === 'provider-key' || fix.kind === 'credential') return 'credentials'
	if (fix.kind === 'connector' || fix.kind === 'connector-for-tools') return 'connectors'
	return 'providers'
}

/** The credential that sets `setting`, or `undefined` when it isn't set by one. */
export function credentialOf({ fix }: MissingSetting): string | undefined {
	if (fix.kind === 'provider-key') return providerCredential(fix.provider)
	if (fix.kind === 'credential') return fix.name
	return undefined
}

/** The first page, in {@link settingsPageOrder}, that sets one of `missing`. */
export function firstPageOf(missing: readonly MissingSetting[]): SettingsPageKind {
	return settingsPageOrder.find((page) => missing.some((setting) => settingsPageOf(setting) === page)) ?? 'credentials'
}

/** What the deployed app still needs before a run can start: nothing without an app. */
export async function readMissing(abortSignal: AbortSignal): Promise<Answer<MissingSetting[]>> {
	const theApp = await readTheApp(abortSignal)
	if (!theApp.ok) return theApp
	if (theApp.value === undefined) return { ok: true, value: [] }
	return read(missingPath, z.array(MissingSetting), abortSignal)
}

const listeners = new Set<() => void>()

/**
 * Calls `listener` whenever this page changed a setting, such as a credential, until `abortSignal`
 * aborts. The engine sends no change for those, so what shows what's missing listens here too.
 */
export function onSettingsChange(listener: () => void, abortSignal: AbortSignal): void {
	if (abortSignal.aborted) return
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

/** Tells every listener that this page changed a setting. */
export function settingsChanged(): void {
	for (const listener of listeners) listener()
}
