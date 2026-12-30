import { HostToolTransientError, type HostToolContext, type SignInNeededError } from '@mesh-flow/gateway'
import { sessionRefused, signInAgainError } from './sign-in-again-error.mts'
import type { ReadSiteAccess, SiteAccess } from './site-access.mts'

/**
 * The error for a call whose token GitLab no longer takes, with `used` the token it sent: a sign-in
 * again, unless the session was renewed while the call was on its way, which ends the access token
 * it had. Then the call can go again, with the renewed one.
 */
export async function refusedTokenError(
	readSiteAccess: ReadSiteAccess,
	context: HostToolContext,
	used: SiteAccess,
): Promise<HostToolTransientError | SignInNeededError | undefined> {
	if (!used.signedIn) return undefined
	const current = await readSiteAccess(context, used.url)
	if (current.token !== used.token)
		return new HostToolTransientError(`The GitLab session at ${used.url} was renewed while the call was on its way. Try again.`)
	return signInAgainError(used.url, sessionRefused)
}
