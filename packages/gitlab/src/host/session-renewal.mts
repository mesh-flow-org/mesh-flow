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
	/** How long a renewal may take, whoever waits for it. Default: {@link defaultRenewWithin}. */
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

/** How long a renewal may take, whoever waits for it, unless told otherwise. */
export const defaultRenewWithin = duration.of('30s')

/** The grant a refresh token is traded in with, as OAuth names it. */
const refreshTokenGrant = 'refresh_token'

/**
 * Renews GitLab sessions with their refresh tokens, one renewal per site at a time: GitLab hands
 * out a new refresh token with each, and takes the old one no more, so two at once would end each
 * other. A renewal runs to its end, within `renewWithin`, whoever stops waiting for it: one
 * stopped half way may have spent the refresh token without keeping the new one.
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

	const renew = async (site: string, stale: RenewableSession, abortSignal: AbortSignal): Promise<OauthSession> => {
		const { credentials } = options
		let response: Response
		try {
			response = await formRequest(
				send,
				`${site}/oauth/token`,
				{ grant_type: refreshTokenGrant, refresh_token: stale.refreshToken, client_id: stale.clientId },
				abortSignal,
			)
		} catch (error) {
			// Also when it took longer than `renewWithin`, which is all that aborts it: the next call tries again.
			throw new HostToolTransientError(`GitLab at ${site} didn't answer the renewal of its session.`, { cause: error })
		}
		const answer: unknown = await response.json().catch(() => undefined)
		if (response.ok) {
			const tokens = TokenAnswer.safeParse(answer)
			if (!tokens.success)
				throw new Error(`GitLab at ${site} renewed its session with an answer that isn't one:\n${z.prettifyError(tokens.error)}`)
			const renewed = sessionOf(tokens.data, now(), stale.clientId)
			const ownSite = { url: site, clientId: stale.clientId }
			await credentials.update(
				sessionCredentialOf(site),
				(current) => (sameSession(sessionIn(current, ownSite), stale) ? JSON.stringify(renewed) : undefined),
				abortSignal,
			)
			return renewed
		}
		if (unavailable(response.status) || response.status === requestTimeout)
			throw new HostToolTransientError(`GitLab at ${site} answered ${String(response.status)} to the renewal of its session.`)
		const kept = await renewedElsewhere(credentials, { url: site, clientId: stale.clientId }, stale, otherRenewalWithin, abortSignal)
		if (kept !== undefined) return kept
		const refused = TokenError.safeParse(answer)
		throw signInAgainError(site, `GitLab ended the session${refused.success ? ` (${describedError(refused.data)})` : ''}`)
	}

	return async (site, stale, abortSignal) => {
		let renewal = renewing.get(site)
		if (renewal === undefined) {
			renewal = renew(site, stale, renewWithin.toAbortSignal()).finally(() => {
				renewing.delete(site)
			})
			renewal.catch(() => undefined)
			renewing.set(site, renewal)
		}
		return untilAborted(renewal, abortSignal)
	}
}

/**
 * How long a renewal GitLab refused looks for a session another renewal keeps meanwhile, unless
 * told otherwise: one with the same refresh token that GitLab answered first may still be on its
 * way to the store.
 */
export const defaultOtherRenewalWithin = duration.of('5s')

/** How often a refused renewal looks for a session another renewal kept. */
const lookForRenewedEvery = duration.of('250ms')

/** The session another renewal of `stale` kept, once it is there, or nothing when none is `within`. */
async function renewedElsewhere(
	credentials: CredentialReader,
	site: Site,
	stale: OauthSession,
	within: Duration,
	abortSignal: AbortSignal,
): Promise<OauthSession | undefined> {
	const until = within.after(new Date())
	for (;;) {
		const kept = await readOauthSession(credentials, site, abortSignal)
		if (kept === undefined) return undefined
		if (!sameSession(kept, stale)) return kept
		if (new Date() >= until) return undefined
		await sleep(lookForRenewedEvery, abortSignal)
	}
}

/** Whether `kept` is `session`, by its tokens. */
function sameSession(kept: OauthSession | undefined, session: OauthSession): boolean {
	return kept !== undefined && kept.accessToken === session.accessToken && kept.refreshToken === session.refreshToken
}
