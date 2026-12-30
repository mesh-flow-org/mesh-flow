import type { MissingSetting } from '@mesh-flow/gateway'
import { isConnectorRegistry, type ConnectorSite, type PackageRegistry, type Site } from '@mesh-flow/protocol'
import type { LoadedConnector } from '../connectors/load-connectors.mts'

/** What an app uses connectors for: the host tools it calls, the registries it restores from and the sites it reaches. */
export interface ConnectorUse {
	readonly tools: readonly string[]
	readonly registries: readonly PackageRegistry[]
	readonly sites: readonly ConnectorSite[]
}

/** The settings the connectors behind `use` still need. */
export type ConnectorSettingsCheck = (use: ConnectorUse, abortSignal: AbortSignal) => Promise<MissingSetting[]>

/**
 * The settings check of the loaded connectors: for an app, each connector it uses, by a host tool,
 * a registry or a site, says what it still needs, for the sites of it the app reaches.
 */
export function connectorSettingsOf(connectors: readonly LoadedConnector[]): ConnectorSettingsCheck {
	return async ({ tools, registries, sites }, abortSignal) => {
		const sitesOf = (connector: LoadedConnector): Site[] =>
			sites.flatMap(({ connector: name, ...site }) => (name === connector.name ? [site] : []))
		const used = connectors.filter(
			(connector) =>
				connector.tools.some((tool) => tools.includes(tool.name)) ||
				registries.some((registry) => isConnectorRegistry(registry) && registry.connector === connector.name) ||
				sitesOf(connector).length > 0,
		)
		const missing = await Promise.all(
			used.map(async (connector) => (await connector.missingSettings?.(sitesOf(connector), abortSignal)) ?? []),
		)
		return missing.flat()
	}
}
