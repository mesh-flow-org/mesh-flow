import { ConnectorSite } from '@mesh-flow/protocol'

/** Every site declared in this process, by connector and URL, so each is there once. */
const declared = new Map<string, ConnectorSite>()

/** What else {@link connectorSite} declares about a site besides its URL. */
export interface ConnectorSiteOptions {
	/**
	 * The OAuth client the user signs in to the site with, such as an app an admin of the team's
	 * GitLab registered. Not a secret, so it may live in git. Without it, the site takes a token.
	 */
	readonly clientId?: string
}

/**
 * Declares that the app's code reaches a site of a connector, such as a GitLab of the team's own,
 * and gives it back as the connector keeps it: its URL checked, without a slash at the end. A
 * connector's `connect` calls it when a module makes a connection, so the app's build lists the
 * site: the engine asks for its credential or sign-in, and a run's gateway reaches only the sites
 * its app lists.
 *
 * @param connector - The connector the site is of, such as `gitlab`.
 * @param url - The site's URL, such as `https://gitlab.example.com`.
 * @returns The site, its URL with the host in lower case and without a slash at the end.
 * @throws When `url` isn't an https URL of a site (or http on this machine), such as one with a
 * password or a query in it, or when the site was declared with another client ID already.
 *
 * @example
 * ```ts
 * export function connect({ url, clientId }: ConnectOptions): Connection {
 * 	const site = connectorSite('gitlab', url, clientId === undefined ? {} : { clientId })
 * 	return connectionTo(site.url)
 * }
 * ```
 */
export function connectorSite(connector: string, url: string, options: ConnectorSiteOptions = {}): ConnectorSite {
	const site = ConnectorSite.parse({ connector, url, ...(options.clientId === undefined ? {} : { clientId: options.clientId }) })
	const key = `${site.connector} ${site.url}`
	const known = declared.get(key)
	if (known !== undefined && known.clientId !== site.clientId)
		throw new Error(
			`${site.url} is declared for ${site.connector} twice, with ${clientIdText(known)} and with ${clientIdText(site)}: use one connection for it.`,
		)
	declared.set(key, site)
	return site
}

/** How an error names the client ID of `site`. */
function clientIdText(site: ConnectorSite): string {
	return site.clientId === undefined ? 'no client ID' : `client ID ${site.clientId}`
}

/** Every connector site declared in this process, sorted: what the app's runs may reach. */
export function definedSites(): ConnectorSite[] {
	return [...declared.values()].toSorted(
		(first, second) => first.connector.localeCompare(second.connector) || first.url.localeCompare(second.url),
	)
}
