import type { ProxyDecision } from './proxy-decision.mts'

/** What the proxy's two kinds of connection share: how they decide, and when they have to stop. */
export interface ProxyContext {
	/** Looks the host up, asks the check, and logs what it decided. Never rejects. */
	readonly decide: (host: string, port: number) => Promise<ProxyDecision>
	/** Logs and keeps a refusal, such as of a tunnel that named no host. */
	readonly refuse: (line: string) => void
	/** Aborted once the proxy closes: nothing new is opened, and what is open is dropped. */
	readonly closeAbortSignal: AbortSignal
}
