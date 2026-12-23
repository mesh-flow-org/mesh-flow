/**
 * Whether a connector's service can be reached without the user signing in: a session, until when
 * if the connector knows, or none. A connector's `session` resolves it, for views such as the UI's
 * connectors page.
 *
 * ```ts
 * const shown: ConnectorSession = { status: 'signed-in', expiresAt: session.endsAt }
 * ```
 */
export type ConnectorSession =
	| {
			readonly status: 'signed-in'
			/** When the session ends, if the service says so. A renewal may move it. */
			readonly expiresAt?: Date
	  }
	| { readonly status: 'sign-in-needed' }
