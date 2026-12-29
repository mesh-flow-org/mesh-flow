import type { ProxyDecision } from './proxy-decision.mts'

/** What the proxy's two kinds of connection share: how they decide, and when they have to stop. */
export interface ProxyContext {
	/** Looks the host up, asks the check, and logs what it decided. Never rejects. */
	readonly decide: (host: string, port: number) => Promise<ProxyDecision>
	/** Where the proxy logs what it refused before it could decide, such as a tunnel that named no host. */
	readonly log: (line: string) => void
	/** Aborted once the proxy closes: nothing new is opened, and what is open is dropped. */
	readonly stopping: AbortSignal
}
