import type { Site } from '@mesh-flow/protocol'
import type { CredentialStore } from '../credentials/credential-store.mts'

/** Where the user signs in, as a device flow hands it out: open the URL, then enter the code. */
export interface SignInPrompt {
	/** The page to open, with the code filled in when the service gives one. */
	readonly url: string
	/** The code to enter, or to check against the one the page shows. */
	readonly code: string
	/** When the code stops working, and the sign-in has to start again. */
	readonly expiresAt: Date
}

/** What a connector's sign-in gets. */
export interface ConnectorSignInContext {
	/**
	 * The connector's own credentials, named `<connector>/...`: its settings, and the session it
	 * signs in to. Unlike a host tool's, these can be written.
	 */
	readonly credentials: CredentialStore
	/** Shows the user where to sign in. Called once the service has handed out a code. */
	readonly show: (prompt: SignInPrompt) => void
	/** Stops waiting for the user, such as on Ctrl+C. */
	readonly abortSignal: AbortSignal
	/**
	 * The site to sign in to, for a connector with a session per site, such as one GitLab of several:
	 * one the app declares, or one of the connector's own `sites`, with the OAuth client to sign in
	 * with. Absent for a connector with one session.
	 */
	readonly site?: Site
}

/**
 * Signs the user in to a connector's service and keeps the session in the credential store, for
 * `mesh-flow login <connector>`. Resolves once the user approved; until then it waits.
 */
export type ConnectorSignIn = (context: ConnectorSignInContext) => Promise<void>
