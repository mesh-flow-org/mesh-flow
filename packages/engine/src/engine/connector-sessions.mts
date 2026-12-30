import { duration, type Duration } from '@mesh-flow/duration'
import type { ConnectorSession } from '@mesh-flow/gateway'
import type { ConnectorSite, Site } from '@mesh-flow/protocol'
import { abortable } from '@mesh-flow/sandbox'
import type { LoadedConnector } from '../connectors/load-connectors.mts'
import type { ShownConnector, ShownSession, ShownSite } from '../control/shown-connector.mts'
import { messageOf } from '../errors.mts'

/** The connectors the engine loaded, with their sessions, for views such as the UI's connectors page. */
export interface ConnectorSessions {
	/**
	 * Each connector, with its session where the connector can tell, asked of every connector at
	 * once. A connector with sites, its own or ones in `declared`, has a session per site.
	 */
	readonly list: (abortSignal: AbortSignal, declared?: readonly ConnectorSite[]) => Promise<ShownConnector[]>
	/**
	 * Calls `listener` with a connector's name each time its session may have changed, until
	 * `abortSignal` aborts: a sign-in finished, or its work found the session over.
	 */
	readonly onChange: (listener: (connector: string) => void, abortSignal: AbortSignal) => void
}

/** What {@link connectorSessionsOf} shows of a loaded connector. */
export type SessionConnector = Pick<LoadedConnector, 'name' | 'package' | 'signIn' | 'session' | 'sites' | 'onSessionChange'>

/**
 * How long a connector may take to say whether it is signed in, unless told otherwise: it may ask
 * its service, and one that doesn't answer mustn't hold up the list of all of them.
 */
const defaultAnswerWithin = duration.of('10s')

/** The sessions of `connectors`. A connector's session is only asked for when it's listed. */
export function connectorSessionsOf(
	connectors: readonly SessionConnector[],
	answerWithin: Duration = defaultAnswerWithin,
): ConnectorSessions {
	const shownSession = async (
		name: string,
		session: (abortSignal: AbortSignal) => Promise<ConnectorSession>,
		abortSignal: AbortSignal,
	): Promise<ShownSession> => {
		const checkAbortSignal = AbortSignal.any([abortSignal, answerWithin.toAbortSignal()])
		try {
			const found = await abortable(session(checkAbortSignal), checkAbortSignal)
			if (found.status === 'signed-in' && found.expiresAt !== undefined)
				return { status: 'signed-in', expiresAt: found.expiresAt.toISOString() }
			return { status: found.status }
		} catch (error) {
			abortSignal.throwIfAborted()
			if (checkAbortSignal.aborted)
				return { status: 'failed', reason: `${name} didn't say within ${answerWithin.toString()} whether it is signed in.` }
			return { status: 'failed', reason: messageOf(error) }
		}
	}

	/** A site, with its session where it signs in, which takes a client ID, and the connector can tell. */
	const shownSite = async ({ name, signIn, session }: SessionConnector, site: Site, abortSignal: AbortSignal): Promise<ShownSite> => {
		const signsIn = signIn !== undefined && site.clientId !== undefined
		const listed = { url: site.url, signsIn }
		if (!signsIn || session === undefined) return listed
		return {
			...listed,
			session: await shownSession(`${name} at ${site.url}`, (checkAbortSignal) => session(checkAbortSignal, site), abortSignal),
		}
	}

	const shown = async (
		connector: SessionConnector,
		declared: readonly ConnectorSite[],
		abortSignal: AbortSignal,
	): Promise<ShownConnector> => {
		const { name, package: from, signIn, session } = connector
		const listed = { name, package: from, signsIn: signIn !== undefined }
		const sites = sitesOf(connector, declared)
		if (sites.length > 0) {
			const shownSites = await Promise.all(sites.map((site) => shownSite(connector, site, abortSignal)))
			const declaredUrls = declaredFor(name, declared)
			// A site of the connector's own that the app doesn't declare, such as gitlab.com, shows once
			// signed in to, or when its session can't be read, so a problem with it isn't hidden.
			const declaredOrSignedIn = shownSites.filter(
				(site) => declaredUrls.has(site.url) || (site.session !== undefined && site.session.status !== 'sign-in-needed'),
			)
			return declaredOrSignedIn.length > 0 ? { ...listed, sites: declaredOrSignedIn } : listed
		}
		if (signIn === undefined || session === undefined) return listed
		return { ...listed, session: await shownSession(name, session, abortSignal) }
	}

	return Object.freeze<ConnectorSessions>({
		list: (abortSignal, declared = []) => Promise.all(connectors.map((connector) => shown(connector, declared, abortSignal))),
		onChange: (listener, abortSignal) => {
			for (const { name, onSessionChange } of connectors)
				onSessionChange?.(() => {
					listener(name)
				}, abortSignal)
		},
	})
}

/**
 * The sites of `connector`: its own, then those `declared` for it, each once. A site of the
 * connector's own goes by the connector, whatever the app declares.
 */
function sitesOf({ name, sites = [] }: SessionConnector, declared: readonly ConnectorSite[]): Site[] {
	const ofApp = declared.flatMap(({ connector, ...site }) => (connector === name ? [site] : []))
	const own = new Set(sites.map(({ url }) => url))
	return [...sites, ...ofApp.filter(({ url }) => !own.has(url))]
}

/** The URLs of the sites `declared` for the connector `name`. */
function declaredFor(name: string, declared: readonly ConnectorSite[]): Set<string> {
	return new Set(declared.flatMap(({ connector, url }) => (connector === name ? [url] : [])))
}
