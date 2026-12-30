import { duration } from '@mesh-flow/duration'
import type { CredentialReader } from '@mesh-flow/gateway'
import type { Site } from '@mesh-flow/protocol'
import { z } from 'zod'
import { gitlabConnector, siteKey } from '../site.mts'

/**
 * A GitLab session from a sign-in, as the credential store keeps it, one per site: the access
 * token, when it stops working, the refresh token that gets the next one, when GitLab gave one,
 * and the client ID it was signed in with, which a renewal has to send along.
 */
export const OauthSession = z.object({
	accessToken: z.string().min(1),
	/** When the access token stops working, as GitLab said. Absent when it didn't say. */
	expiresAt: z.iso.datetime().optional(),
	/** Gets a new access token once this one ran out, without the user. GitLab hands out a new one with each. */
	refreshToken: z.string().min(1).optional(),
	/** The OAuth application the session is of. A session of another one, such as before the app changed it, counts as none. */
	clientId: z.string().min(1),
})
export type OauthSession = z.infer<typeof OauthSession>

/**
 * The name of a GitLab's session in the gateway's credential store, one per site.
 *
 * @param site - The site's URL, in the one way `SiteUrl` keeps it.
 * @returns The credential's name, after the site's host and path.
 *
 * @example
 * ```ts
 * sessionCredentialOf('https://gitlab.example.com') // 'gitlab/gitlab.example.com/session'
 * ```
 */
export function sessionCredentialOf(site: string): string {
	return `${gitlabConnector}/${siteKey(site)}/session`
}

/**
 * The session kept for `site`, or nothing when there is none, it is of another client ID than
 * the site's, or what is kept isn't one, such as one from an older version.
 */
export async function readOauthSession(
	credentials: CredentialReader,
	site: Site,
	abortSignal: AbortSignal,
): Promise<OauthSession | undefined> {
	return sessionIn(await credentials.get(sessionCredentialOf(site.url), abortSignal), site)
}

/** The session in `kept`, as the credential store keeps it, if it is one of `site`'s client ID. */
export function sessionIn(kept: string | undefined, site: Site): OauthSession | undefined {
	if (kept === undefined || site.clientId === undefined) return undefined
	try {
		const parsed = OauthSession.safeParse(JSON.parse(kept))
		return parsed.success && parsed.data.clientId === site.clientId ? parsed.data : undefined
	} catch {
		// Not JSON: as good as no session, and the next sign-in writes a good one.
		return undefined
	}
}

/** What GitLab's token endpoint answers once it hands out tokens, for a device code or a refresh token. */
export const TokenAnswer = z.object({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1).optional(),
	/** In seconds. */
	expires_in: z.number().int().positive().optional(),
})

/** The session `answer` starts, at `now`, of the OAuth application `clientId`. */
export function sessionOf(answer: z.infer<typeof TokenAnswer>, now: Date, clientId: string): OauthSession {
	return {
		accessToken: answer.access_token,
		...(answer.expires_in === undefined ? {} : { expiresAt: duration({ seconds: answer.expires_in }).after(now).toISOString() }),
		...(answer.refresh_token === undefined ? {} : { refreshToken: answer.refresh_token }),
		clientId,
	}
}
