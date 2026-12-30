/** What the user signs in to: a connector's service, and for a connector with a session per site, which site. */
export interface SignInTarget {
	/** The connector, as `mesh-flow login` names it. */
	readonly connector: string
	/** The site of the connector, such as one GitLab of several. Absent for a connector with one session. */
	readonly site?: string | undefined
}

/**
 * Tells sign-ins apart: one per connector, or per site of a connector with a session per site.
 * Calls that need the same sign-in share it by this key.
 */
export function signInKey({ connector, site }: SignInTarget): string {
	return site === undefined ? connector : `${connector} ${site}`
}
