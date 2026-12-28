import { duration, type Duration } from '@mesh-flow/duration'
import type { ConnectorSession } from '@mesh-flow/gateway'
import { abortable } from '@mesh-flow/sandbox'
import type { LoadedConnector } from '../connectors/load-connectors.mts'
import type { ShownConnector, ShownSession } from '../control/shown-connector.mts'
import { messageOf } from '../errors.mts'

/** The connectors the engine loaded, with their sessions, for views such as the UI's connectors page. */
export interface ConnectorSessions {
	/** Each connector, with its session where the connector can tell, asked of every connector at once. */
	readonly list: (abortSignal: AbortSignal) => Promise<ShownConnector[]>
	/**
	 * Calls `listener` with a connector's name each time its session may have changed, until
	 * `abortSignal` aborts: a sign-in finished, or its work found the session over.
	 */
	readonly onChange: (listener: (connector: string) => void, abortSignal: AbortSignal) => void
}

/** What {@link connectorSessionsOf} shows of a loaded connector. */
export type SessionConnector = Pick<LoadedConnector, 'name' | 'package' | 'signIn' | 'session' | 'onSessionChange'>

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

	const shown = async ({ name, package: from, signIn, session }: SessionConnector, abortSignal: AbortSignal): Promise<ShownConnector> => ({
		name,
		package: from,
		signsIn: signIn !== undefined,
		...(signIn === undefined || session === undefined ? {} : { session: await shownSession(name, session, abortSignal) }),
	})

	return Object.freeze<ConnectorSessions>({
		list: (abortSignal) => Promise.all(connectors.map((connector) => shown(connector, abortSignal))),
		onChange: (listener, abortSignal) => {
			for (const { name, onSessionChange } of connectors)
				onSessionChange?.(() => {
					listener(name)
				}, abortSignal)
		},
	})
}
