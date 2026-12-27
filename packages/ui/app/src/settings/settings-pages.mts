import type { SettingsPageKind } from '../_shared/missing-settings.mts'
import { ConnectorsRoute, CredentialsRoute, ProvidersRoute } from './_routes.mts'

/** The route of each settings page, by what it sets. */
export const settingsRoutes = {
	credentials: CredentialsRoute,
	connectors: ConnectorsRoute,
	providers: ProvidersRoute,
} as const satisfies Record<SettingsPageKind, unknown>

/** The settings pages, in the order the menu and the settings page list them. */
export const settingsPages = [
	{
		kind: 'credentials',
		label: 'Credentials',
		description: "tokens, webhook secrets, service settings and the providers' keys; values never come back.",
	},
	{
		kind: 'connectors',
		label: 'Connectors',
		description: 'the connectors the engine loads, and signing in to their services.',
	},
	{
		kind: 'providers',
		label: 'Providers',
		description: "the model providers the app's config declares, and the models each offers.",
	},
] as const satisfies readonly { readonly kind: SettingsPageKind; readonly label: string; readonly description: string }[]
