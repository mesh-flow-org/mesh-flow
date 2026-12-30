import { duration, sleep, type Duration } from '@mesh-flow/duration'
import { HostToolTransientError, unavailable, type CredentialReader, type CredentialStore } from '@mesh-flow/gateway'
import type { Site } from '@mesh-flow/protocol'
import { z } from 'zod'
import { requestTimeout } from './gitlab-statuses.mts'
import { describedError, formRequest, TokenError } from './oauth-request.mts'
import { readOauthSession, sessionCredentialOf, sessionIn, sessionOf, TokenAnswer, type OauthSession } from './oauth-session.mts'
import { signInAgainError } from './sign-in-again-error.mts'
import { untilAborted } from './until-aborted.mts'

/** What {@link sessionRenewal} works with. */
export interface SessionRenewalOptions {
	/** The connector's own credentials, which a renewed session goes to. */
	readonly credentials: CredentialStore
	/** Sends the renewals. Default: the global `fetch`. */
	readonly fetch?: typeof fetch
	/** The time now. Default: the clock. */
	readonly now?: () => Date
	/** How long a renewal's request to GitLab may take, whoever waits for it. Default: {@link defaultRenewWithin}. */
	readonly renewWithin?: Duration
	/**
	 * How long a renewal GitLab refused looks for the session another renewal keeps meanwhile, before
	 * it asks for a sign-in. Default: {@link defaultOtherRenewalWithin}.
	 */
	readonly otherRenewalWithin?: Duration
}

/** A session that can be renewed: one with a refresh token. */
export type RenewableSession = OauthSession & { readonly refreshToken: string }

/** Renews the session of `site`: see {@link sessionRenewal}. */
export type RenewSession = (site: string, session: RenewableSession, abortSignal: AbortSignal) => Promise<OauthSession>

/** How long a renewal's request to GitLab may take, whoever waits for it, unless told otherwise. */
export const defaultRenewWithin = duration.of('30s')

/**
 * How long a renewal GitLab refused looks for a session another renewal keeps meanwhile, unless
 * told otherwise: one with the same refresh token that GitLab answered first may still be on its
 * way to the store.
 */
export const defaultOtherRenewalWithin = duration.of('5s')

/**
 * How long keeping a renewed session in the credential store may take. Apart from the request's
 * limit: tokens GitLab handed out at the end of it are kept still, as the old ones are spent.
 */
const keepWithin = duration.of('10s')

/** How often a refused renewal looks for a session another renewal kept. */
const lookForRenewedEvery = duration.of('250ms')

/** The grant a refresh token is traded in with, as OAuth names it. */
const refreshTokenGrant = 'refresh_token'

/**
 * Renews GitLab sessions with their refresh tokens, one renewal per site at a time: GitLab hands
 * out a new refresh token with each, and takes the old one no more, so two at once would end each
 * other. A renewal runs to its end whoever stops waiting for it: one stopped half way may have
 * spent the refresh token without keeping the new one. Its request to GitLab takes `renewWithin`
 * at most; tokens GitLab handed out are then kept with a limit of their own.
 *
 * Another process on the same credential store, or a call that read the session just before a
 * renewal ended, may renew with a refresh token that was spent already. GitLab refuses that one,
 * and the session kept meanwhile is used instead; a renewed session never goes over one that
 * another renewal or a sign-in kept meanwhile.
 */
export function sessionRenewal(options: SessionRenewalOptions): RenewSession {
	const send = options.fetch ?? fetch
	const now = options.now ?? (() => new Date())
	const renewWithin = options.renewWithin ?? defaultRenewWithin
	const otherRenewalWithin = options.otherRenewalWithin ?? defaultOtherRenewalWithin
	const renewing = new Map<string, Promise<OauthSession>>()

	/** GitLab's answer to the renewal, read within `renewWithin`. */
	const ask = async (site: string, stale: RenewableSession): Promise<{ response: Response; answer: unknown }> => {
		const requestAbortSignal = renewWithin.toAbortSignal()
		try {
			const response = await formRequest(
				send,
				`${site}/oauth/token`,
				{ grant_type: refreshTokenGrant, refresh_token: stale.refreshToken, client_id: stale.clientId },
				requestAbortSignal,
			)
			return { response, answer: await response.json().catch(() => undefined) }
		} catch (error) {
			// Also when it took longer than `renewWithin`, which is all that aborts it: the next call tries again.
			throw new HostToolTransientError(`GitLab at ${site} didn't answer the renewal of its session.`, { cause: error })
		}
	}

	const renew = async (site: string, stale: RenewableSession): Promise<OauthSession> => {
		const { credentials } = options
		const ownSite = { url: site, clientId: stale.clientId }
		const { response, answer } = await ask(site, stale)
		if (response.ok) {
			const tokens = TokenAnswer.safeParse(answer)
			if (!tokens.success)
				throw new Error(`GitLab at ${site} renewed its session with an answer that isn't one:\n${z.prettifyError(tokens.error)}`)
			const renewed = sessionOf(tokens.data, now(), stale.clientId)
			await credentials.update(
				sessionCredentialOf(site),
				(current) => (sameSession(sessionIn(current, ownSite), stale) ? JSON.stringify(renewed) : undefined),
				keepWithin.toAbortSignal(),
			)
			return renewed
		}
		if (unavailable(response.status) || response.status === requestTimeout)
			throw new HostToolTransientError(`GitLab at ${site} answered ${String(response.status)} to the renewal of its session.`)
		const kept = await renewedElsewhere(credentials, ownSite, stale, otherRenewalWithin)
		if (kept !== undefined) return kept
		const refused = TokenError.safeParse(answer)
		throw signInAgainError(site, `GitLab ended the session${refused.success ? ` (${describedError(refused.data)})` : ''}`)
	}

	return async (site, stale, abortSignal) => {
		let renewal = renewing.get(site)
		if (renewal === undefined) {
			renewal = renew(site, stale).finally(() => {
				renewing.delete(site)
			})
			renewal.catch(() => undefined)
			renewing.set(site, renewal)
		}
		return untilAborted(renewal, abortSignal)
	}
}

/** The session another renewal of `stale` kept, once it is there, or nothing when none is `within`. */
async function renewedElsewhere(
	credentials: CredentialReader,
	site: Site,
	stale: OauthSession,
	within: Duration,
): Promise<OauthSession | undefined> {
	const deadline = within.toAbortSignal()
	try {
		for (;;) {
			const kept = await readOauthSession(credentials, site, deadline)
			if (kept === undefined) return undefined
			if (!sameSession(kept, stale)) return kept
			await sleep(lookForRenewedEvery, deadline)
		}
	} catch (error) {
		// None came within the time: the renewal was refused for good.
		if (deadline.aborted) return undefined
		throw error
	}
}

/** Whether `kept` is `session`, by its tokens. */
function sameSession(kept: OauthSession | undefined, session: OauthSession): boolean {
	return kept !== undefined && kept.accessToken === session.accessToken && kept.refreshToken === session.refreshToken
}
