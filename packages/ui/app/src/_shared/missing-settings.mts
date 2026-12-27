import { z } from 'zod'
import { read, type Answer } from './api.mts'
import { MissingSetting, providerCredential } from './settings.mts'
import { sharedRead } from './shared-read.mts'
import { missingPath, readTheApp } from './the-app.mts'

/** The settings page that sets a missing setting. */
export type SettingsPageKind = 'credentials' | 'connectors' | 'providers'

/** The settings pages, in the order a link to what's missing picks them. */
export const settingsPageOrder: readonly SettingsPageKind[] = ['credentials', 'connectors', 'providers']

/**
 * Which page sets `setting`: a provider's key or a credential on the credentials page, a connector,
 * or what a connector says it needs, on the connectors page, and anything else, such as a model no
 * provider offers, on the providers page, which shows the config it's a change to.
 */
export function settingsPageOf({ fix }: MissingSetting): SettingsPageKind {
	if (fix.kind === 'provider-key' || fix.kind === 'credential') return 'credentials'
	if (fix.kind === 'connector' || fix.kind === 'connector-for-tools') return 'connectors'
	if (fix.connector !== undefined) return 'connectors'
	return 'providers'
}

/** The credential that sets `setting`, or `undefined` when it isn't set by one. */
export function credentialOf({ fix }: MissingSetting): string | undefined {
	if (fix.kind === 'provider-key') return providerCredential(fix.provider)
	if (fix.kind === 'credential') return fix.name
	return undefined
}

/** The first page, in {@link settingsPageOrder}, that sets one of `missing`, or the credentials page when nothing is missing. */
export function firstPageOf(missing: readonly MissingSetting[]): SettingsPageKind {
	return settingsPageOrder.find((page) => missing.some((setting) => settingsPageOf(setting) === page)) ?? 'credentials'
}

/** What the deployed app still needs before a run can start: nothing without an app. */
async function readMissingOnce(abortSignal: AbortSignal): Promise<Answer<MissingSetting[]>> {
	const theApp = await readTheApp(abortSignal)
	if (!theApp.ok) return theApp
	if (theApp.value === undefined) return { ok: true, value: [] }
	return read(missingPath, z.array(MissingSetting), abortSignal)
}

// The engine asks every keyed provider for its models to answer, so the parts of a page that show
// what's missing share one read.
const missingRead = sharedRead(readMissingOnce)

/**
 * What the deployed app still needs before a run can start: nothing without an app. Callers that
 * ask at the same time share one read, unless `forgetMissing` was called in between.
 */
export const readMissing: (abortSignal: AbortSignal) => Promise<Answer<MissingSetting[]>> = missingRead.read

/** Makes the next `readMissing` read afresh: after a change a read under way may miss. */
export const forgetMissing: () => void = missingRead.forget
