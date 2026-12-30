import { ConnectorName, SiteUrl } from '@mesh-flow/protocol'

/** What the user signs in to: a connector's service, and for a connector with a session per site, which site. */
export interface SignInTarget {
	readonly connector: ConnectorName
	/** The site of the connector, such as one GitLab of several. Absent for a connector with one session. */
	readonly site?: string | undefined
}

/** What a {@link SignInNeededError} says besides its connector. */
export interface SignInNeededOptions {
	/** What the user reads. Default: to sign in, and with which `mesh-flow login`. */
	readonly message?: string
	/** The site to sign in to, for a connector with a session per site. */
	readonly site?: string
}

/**
 * A host tool can't do its work until the user signs in to its connector's service again: there is
 * no session, or the service ended it. Throw it before the tool changes anything, since the runtime
 * waits for the sign-in and then calls the tool again with the same input. A connector with a
 * session per site, such as one per GitLab, names the site too.
 *
 * ```ts
 * const session = await readSession(credentials, abortSignal)
 * if (session === undefined) throw new SignInNeededError('aws', { message: 'Sign in to AWS: `mesh-flow login aws`.' })
 * if (siteSession === undefined) throw new SignInNeededError('forge', { site: 'https://forge.example.com' })
 * ```
 */
export class SignInNeededError extends Error {
	override readonly name: string = 'SignInNeededError'
	/** The connector to sign in to, as `mesh-flow login` names it. */
	readonly signInTo: ConnectorName
	/** The site of the connector to sign in to, when it has a session per site. */
	readonly signInSite?: string

	constructor(connector: string, options: SignInNeededOptions = {}) {
		const site = options.site === undefined ? undefined : SiteUrl.parse(options.site)
		super(options.message ?? `Sign in to ${site ?? connector}: \`${loginCommand(connector, site)}\`.`)
		this.signInTo = ConnectorName.parse(connector)
		if (site !== undefined) this.signInSite = site
	}
}

/** What the user runs to sign in to `connector`, or to its `site`. */
export function loginCommand(connector: string, site?: string): string {
	return site === undefined ? `mesh-flow login ${connector}` : `mesh-flow login ${connector} ${site}`
}

/**
 * What `error` says the user has to sign in to, if it says so. Checked by its `signInTo` and
 * `signInSite` fields, not by class, since a connector package may bring its own copy of this
 * package. One that names a site that isn't one says nothing: a sign-in without the site would
 * never be the one its tool needs.
 */
export function signInOf(error: unknown): SignInTarget | undefined {
	if (!(error instanceof Error) || !('signInTo' in error)) return undefined
	const connector = ConnectorName.safeParse(error.signInTo)
	if (!connector.success) return undefined
	if (!('signInSite' in error) || error.signInSite === undefined) return { connector: connector.data }
	const site = SiteUrl.safeParse(error.signInSite)
	return site.success ? { connector: connector.data, site: site.data } : undefined
}
