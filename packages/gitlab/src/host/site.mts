import { duration } from '@mesh-flow/duration'
import { declaredSite, HostToolTransientError, SignInNeededError, type CredentialStore, type HostToolContext } from '@mesh-flow/gateway'
import { gitlabComUrl, gitlabConnector, siteKey } from '../site.mts'
import { describedError, formRequest, TokenError } from './device-sign-in.mts'
import { readOauthSession, sessionCredentialOf, sessionOf, TokenAnswer, type OauthSession } from './oauth-session.mts'
import { untilAborted } from './until-aborted.mts'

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

/** A GitLab a call reaches, and the token it reaches it with. */
export interface Site {
	/** The GitLab's URL, without a slash at the end, such as `https://gitlab.com`. */
	readonly url: string
	readonly token: string
	/** Whether the token is from a sign-in, so a refusal means the user has to sign in again, rather than set another token. */
	readonly signedIn: boolean
}

/** Reads the site a call names and the token to reach it with: see {@link siteAccess}. */
export type ReadSite = (context: HostToolContext, url: string) => Promise<Site>

/** What {@link siteAccess} works with. */
export interface SiteAccessOptions {
	/**
	 * The connector's own credentials, to keep a renewed session in. Without them, as in a test
	 * with tokens only, a session that ran out can't be renewed.
	 */
	readonly credentials?: CredentialStore
	/** Sends the renewals. Default: the global `fetch`. */
	readonly fetch?: typeof fetch
	/** The client ID gitlab.com signs in with when the app doesn't declare one. Default: {@link gitlabComClientId}. */
	readonly gitlabComClientId?: string | undefined
	/** The time now. Default: the clock. */
	readonly now?: () => Date
}

/** How long before its end an access token is renewed, so a call doesn't start with one that runs out on the way. */
const renewAhead = duration.of('1m')

/** How long a renewal may take, whoever waits for it. */
const renewWithin = duration.of('30s')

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
export function siteAccess(options: SiteAccessOptions = {}): ReadSite {
	const send = options.fetch ?? fetch
	const now = options.now ?? (() => new Date())
	const publicClientId = Object.hasOwn(options, 'gitlabComClientId') ? options.gitlabComClientId : gitlabComClientId
	/** The renewal under way per site: GitLab hands out a new refresh token with each, so two at once would end each other. */
	const renewing = new Map<string, Promise<OauthSession>>()

	/**
	 * The renewed session of `site`, from the renewal under way or a new one. A renewal runs to its
	 * end, within {@link renewWithin}, whoever stops waiting for it: one stopped half way may have
	 * spent the refresh token without keeping the new one.
	 */
	const renewed = async (site: string, clientId: string, refreshToken: string, abortSignal: AbortSignal): Promise<OauthSession> => {
		let renewal = renewing.get(site)
		if (renewal === undefined) {
			renewal = renew(site, clientId, refreshToken, renewWithin.toAbortSignal()).finally(() => {
				renewing.delete(site)
			})
			renewal.catch(() => undefined)
			renewing.set(site, renewal)
		}
		return untilAborted(renewal, abortSignal)
	}

	const renew = async (site: string, clientId: string, refreshToken: string, abortSignal: AbortSignal): Promise<OauthSession> => {
		const credentials = options.credentials
		if (credentials === undefined) throw signInAgain(site, 'The GitLab session ran out')
		let response: Response
		try {
			response = await formRequest(
				send,
				`${site}/oauth/token`,
				{ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId },
				abortSignal,
			)
		} catch (error) {
			abortSignal.throwIfAborted()
			throw new HostToolTransientError(`GitLab at ${site} didn't answer the renewal of its session.`, { cause: error })
		}
		const answer: unknown = await response.json().catch(() => undefined)
		if (response.ok) {
			const session = sessionOf(TokenAnswer.parse(answer), now())
			await credentials.set(sessionCredentialOf(site), JSON.stringify(session), abortSignal)
			return session
		}
		if (response.status >= 500)
			throw new HostToolTransientError(`GitLab at ${site} answered ${String(response.status)} to the renewal of its session.`)
		const refused = TokenError.safeParse(answer)
		throw signInAgain(site, `GitLab ended the session${refused.success ? ` (${describedError(refused.data)})` : ''}`)
	}

	const signedInToken = async (context: HostToolContext, site: string, clientId: string): Promise<string> => {
		const credentials = options.credentials ?? context.credentials
		const session = await readOauthSession(credentials, site, context.abortSignal)
		if (session === undefined) throw signInAgain(site, 'There is no GitLab session')
		const freshUntil = session.expiresAt === undefined ? undefined : renewAhead.before(new Date(session.expiresAt))
		if (freshUntil === undefined || now() < freshUntil) return session.accessToken
		if (session.refreshToken === undefined) throw signInAgain(site, 'The GitLab session ran out')
		return (await renewed(site, clientId, session.refreshToken, context.abortSignal)).accessToken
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

/** The error that makes the run wait for the user to sign in to `site` again, saying `why`. */
export function signInAgain(site: string, why: string): SignInNeededError {
	return new SignInNeededError(gitlabConnector, {
		message: `${why} at ${site}. Sign in: \`mesh-flow login ${gitlabConnector} ${site}\`.`,
		site,
	})
}
