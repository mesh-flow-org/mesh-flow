import { choice } from '@rooted/components'
import { credentialOf } from '../_shared/missing-settings.mts'
import {
	credentialSetText,
	providerCredential,
	providerKeyText,
	providerOfCredential,
	type ListedProvider,
	type MissingSetting,
} from '../_shared/settings.mts'

/** A credential on the page: one that's stored, the key of a provider the app's config declares, or one the app still needs. */
export interface ShownCredential {
	/** Its name in the credential store, which is also its row's id. */
	readonly name: string
	/** Whether it's set, and for a provider's key, whether it's used. */
	readonly stateText: string
	/** Whether the credential store holds a value, so it can be replaced and removed. */
	readonly stored: boolean
	/** Whether a value can be sent: a provider's key only for a provider the config declares. */
	readonly settable: boolean
	/** Whether the app still needs it before a run can start, even when it's stored. */
	readonly needed: boolean
	/** What the app says about why it needs it, such as a stored key set for another origin, or `''`. */
	readonly neededBecause: string
	/** A value of the right shape, for a setting rather than a secret, or `''` for a secret. */
	readonly example: string
}

/** What a stored provider key shows when no provider the config declares, as far as the page knows, is its provider. */
const unknownProviderText = 'set, for no provider the config declares'

/** How a credential the app still needs, and that isn't stored, is shown. */
const notSetText = 'not set'

/** Whether the app still needs `name`, why, and the example value it gave. */
function neededFor(name: string, missing: readonly MissingSetting[]): Pick<ShownCredential, 'needed' | 'neededBecause' | 'example'> {
	const settings = missing.filter((candidate) => credentialOf(candidate) === name)
	const examples = settings.flatMap(({ fix }) => (fix.kind === 'credential' && fix.example !== undefined ? [fix.example] : []))
	return {
		needed: settings.length > 0,
		neededBecause: settings.map(({ message }) => message).join(' '),
		example: examples[0] ?? '',
	}
}

/**
 * The stored credentials, the keys of the declared providers, set or not, and the credentials the
 * app still needs, by name, those it needs first. Without the declared providers, a stored provider
 * key can only be removed.
 */
export function shownCredentials(
	names: readonly string[],
	providers: readonly ListedProvider[],
	missing: readonly MissingSetting[],
): ShownCredential[] {
	const keys = providers.map((provider) => {
		const name = providerCredential(provider.name)
		return {
			name,
			stateText: providerKeyText(provider),
			stored: names.includes(name),
			settable: true,
			...neededFor(name, missing),
		}
	})
	const others = names
		.filter((name) => !keys.some((key) => key.name === name))
		.map((name) => {
			const settable = providerOfCredential(name) === undefined
			return {
				name,
				stateText: choice(settable, credentialSetText, unknownProviderText),
				stored: true,
				settable,
				...neededFor(name, missing),
			}
		})
	const listed = [...keys, ...others]
	// Two settings can need the same credential, such as two connectors that read one token.
	const notListed = new Set(
		missing.flatMap((setting) => {
			const name = credentialOf(setting)
			return name === undefined || listed.some((credential) => credential.name === name) ? [] : [name]
		}),
	)
	const notStored = [...notListed].map((name) => ({
		name,
		stateText: notSetText,
		stored: false,
		// A provider's key the page doesn't know the provider of can't be tied to an origin.
		settable: providerOfCredential(name) === undefined,
		...neededFor(name, missing),
	}))
	return [...listed, ...notStored].toSorted(
		(left, right) => Number(right.needed) - Number(left.needed) || left.name.localeCompare(right.name),
	)
}

/** What a row shows: a row whose credential shows the same is kept as it is, with a light box it may have open. */
export function rowKey({ name, stateText, stored, settable, needed, neededBecause, example }: ShownCredential): string {
	// Only a stored credential's row shows why it's needed, so the reason only rebuilds that row.
	return JSON.stringify([name, stateText, stored, settable, needed, choice(stored, neededBecause, ''), example])
}
