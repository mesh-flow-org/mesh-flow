import { settingsPageOrder, type SettingsPageKind } from '../_shared/missing-settings.mts'
import { ConnectorsRoute, CredentialsRoute, ProvidersRoute } from './_routes.mts'

/** The route of each settings page, by what it sets. */
export const settingsRoutes = {
	credentials: CredentialsRoute,
	connectors: ConnectorsRoute,
	providers: ProvidersRoute,
} as const satisfies Record<SettingsPageKind, unknown>

/** A settings page, as the menu and the settings page name it. */
export interface SettingsPage {
	/** What it sets, which is also its route. */
	readonly kind: SettingsPageKind
	/** Its name in the menu. */
	readonly label: string
	/** What it's for, after its name on the settings page. */
	readonly description: string
}

/** What each settings page is called, and what it's for. */
const pageTexts: Record<SettingsPageKind, Omit<SettingsPage, 'kind'>> = {
	credentials: {
		label: 'Credentials',
		description: "tokens, webhook secrets, service settings and the providers' keys; values never come back.",
	},
	connectors: {
		label: 'Connectors',
		description: 'the connectors the engine loads, and signing in to their services.',
	},
	providers: {
		label: 'Providers',
		description: "the model providers the app's config declares, and the models each offers.",
	},
}

/** The settings pages, in {@link settingsPageOrder}, as the menu and the settings page list them. */
export const settingsPages: readonly SettingsPage[] = settingsPageOrder.map((kind) => ({ kind, ...pageTexts[kind] }))
