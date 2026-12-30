import { ConnectorSite } from '@mesh-flow/protocol'

/** Every site declared in this process, by connector and URL, so each is there once. */
const declared = new Map<string, ConnectorSite>()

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
 * password or a query in it.
 *
 * @example
 * ```ts
 * export function connect(url: string): Connection {
 * 	const site = connectorSite('gitlab', url)
 * 	return connectionTo(site.url)
 * }
 * ```
 */
export function connectorSite(connector: string, url: string): ConnectorSite {
	const site = ConnectorSite.parse({ connector, url })
	declared.set(`${site.connector} ${site.url}`, site)
	return site
}

/** Every connector site declared in this process, sorted: what the app's runs may reach. */
export function definedSites(): ConnectorSite[] {
	return [...declared.values()].toSorted(
		(first, second) => first.connector.localeCompare(second.connector) || first.url.localeCompare(second.url),
	)
}
