/** What a sign-in is to: a connector, and for a connector with a session per site, which site. */
export interface SignInTarget {
	readonly connector: string
	readonly site?: string | undefined
}

/** Tells sign-ins apart: one per connector, or per site of a connector with a session per site. */
export function signInKey({ connector, site }: SignInTarget): string {
	return site === undefined ? connector : `${connector} ${site}`
}

/** What a sign-in is to, as the pages name it. */
export function signInName({ connector, site }: SignInTarget): string {
	return site === undefined ? connector : `${connector} at ${site}`
}

/** Whether `signIn` is the one to `target`. */
export function isSignInTo(target: SignInTarget): (signIn: SignInTarget) => boolean {
	return (signIn) => signInKey(signIn) === signInKey(target)
}
