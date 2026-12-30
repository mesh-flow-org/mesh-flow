import { duration } from '@mesh-flow/duration'
import {
	declaredSite,
	HostToolTransientError,
	type CredentialStore,
	type HostToolContext,
	type SignInNeededError,
} from '@mesh-flow/gateway'
import { gitlabComUrl, gitlabConnector, siteKey } from '../site.mts'
import { readOauthSession } from './oauth-session.mts'
import { sessionRenewal, type RenewSession, type SessionRenewalOptions } from './session-renewal.mts'
import { signInAgainError } from './sign-in-again-error.mts'

/**
 * The name of a GitLab's token in the gateway's credential store, one per site, such as
 * `gitlab/gitlab.example.com/token`: `mesh-flow credential set gitlab/gitlab.example.com/token`.
 * Only for a site the app connects to without a client ID: one with a client ID signs in.
 */
export function tokenCredentialOf(site: string): string {
	return `${gitlabConnector}/${siteKey(site)}/token`
}

/**
 * The client ID of mesh-flow's own OAuth app on gitlab.com, which `gitlab.public` signs in with.
 * Not registered yet: until it is, gitlab.com takes a token, as a site without a client ID does.
 */
export const gitlabComClientId: string | undefined = undefined

/**
 * The client ID gitlab.com signs in with for `options`: the one they give, also when that is none,
 * or else {@link gitlabComClientId}.
 */
export function publicClientIdOf(options: { readonly gitlabComClientId?: string | undefined }): string | undefined {
	return Object.hasOwn(options, 'gitlabComClientId') ? options.gitlabComClientId : gitlabComClientId
}

/** A GitLab a call reaches, and the token it reaches it with. */
export interface SiteAccess {
	/** The GitLab's URL, without a slash at the end, such as `https://gitlab.com`. */
	readonly url: string
	readonly token: string
	/** Whether the token is from a sign-in, so a refusal means the user has to sign in again, rather than set another token. */
	readonly signedIn: boolean
}

/** Reads the site a call names and the token to reach it with: see {@link siteAccess}. */
export type ReadSiteAccess = (context: HostToolContext, url: string) => Promise<SiteAccess>

/** What {@link siteAccess} works with: how sessions are renewed (see {@link sessionRenewal}), and more. */
export interface SiteAccessOptions extends Partial<Omit<SessionRenewalOptions, 'credentials'>> {
	/**
	 * The connector's own credentials, to keep a renewed session in. Without them, as in a test
	 * with tokens only, a session that ran out can't be renewed.
	 */
	readonly credentials?: CredentialStore
	/** The client ID gitlab.com signs in with when the app doesn't declare one. Default: {@link gitlabComClientId}. */
	readonly gitlabComClientId?: string | undefined
}

/** How long before its end an access token is renewed, so a call doesn't start with one that runs out on the way. */
const renewAhead = duration.of('1m')

/**
 * The GitLab a call names, once it is one the run's app declares, or gitlab.com, which
 * `gitlab.public` reaches without a declaration.
 *
 * @throws When the app doesn't declare the site, and it isn't gitlab.com.
 */
export function declaredGitlabSite(context: Pick<HostToolContext, 'sites'>, url: string): string {
	return declaredSite(context, gitlabConnector, url, [gitlabComUrl])
}

/** The client ID `site` signs in with: the one the app declares it with, or for gitlab.com, the connector's own. */
export function clientIdOf(
	context: Pick<HostToolContext, 'sites'>,
	site: string,
	publicClientId: string | undefined = gitlabComClientId,
): string | undefined {
	const declared = context.sites.find((listed) => listed.connector === gitlabConnector && listed.url === site)
	if (declared !== undefined) return declared.clientId
	return site === gitlabComUrl ? publicClientId : undefined
}

/**
 * How calls reach their GitLab: the site has to be one the app declares, or gitlab.com, and the
 * token is that site's own, so it never reaches another. A site with a client ID uses the session
 * of its sign-in, renewed with its refresh token a minute before it runs out; with none, or once
 * GitLab ended it, the call throws a `SignInNeededError`, and the run waits for the user to sign in
 * again. A site without a client ID uses the token set for it.
 */
export function siteAccess(options: SiteAccessOptions = {}): ReadSiteAccess {
	const now = options.now ?? (() => new Date())
	const publicClientId = publicClientIdOf(options)
	const renewed: RenewSession | undefined =
		options.credentials === undefined ? undefined : sessionRenewal({ ...options, credentials: options.credentials })

	const signedInToken = async (context: HostToolContext, site: string, clientId: string): Promise<string> => {
		const credentials = options.credentials ?? context.credentials
		const session = await readOauthSession(credentials, { url: site, clientId }, context.abortSignal)
		if (session === undefined) throw signInAgainError(site, 'There is no GitLab session')
		const freshUntil = session.expiresAt === undefined ? undefined : renewAhead.before(new Date(session.expiresAt))
		if (freshUntil === undefined || now() < freshUntil) return session.accessToken
		const { refreshToken } = session
		if (refreshToken === undefined || renewed === undefined) throw signInAgainError(site, 'The GitLab session ran out')
		return (await renewed(site, { ...session, refreshToken }, context.abortSignal)).accessToken
	}

	return async (context, url) => {
		const site = declaredGitlabSite(context, url)
		const clientId = clientIdOf(context, site, publicClientId)
		if (clientId !== undefined) return { url: site, token: await signedInToken(context, site, clientId), signedIn: true }
		const credential = tokenCredentialOf(site)
		const token = await context.credentials.get(credential, context.abortSignal)
		if (token === undefined)
			throw new Error(
				`There is no GitLab token for ${site}. Set it with \`mesh-flow credential set ${credential}\`, or give the connection a client ID to sign in with.`,
			)
		return { url: site, token, signedIn: false }
	}
}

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
	return signInAgainError(used.url, 'GitLab no longer takes the session')
}
