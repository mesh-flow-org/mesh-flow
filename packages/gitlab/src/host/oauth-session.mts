import { duration } from '@mesh-flow/duration'
import type { CredentialReader } from '@mesh-flow/gateway'
import { z } from 'zod'
import { gitlabConnector, siteKey } from '../site.mts'

/**
 * A GitLab session from a sign-in, as the credential store keeps it, one per site: the access
 * token, when it stops working, and the refresh token that gets the next one, when GitLab gave one.
 */
export const OauthSession = z.object({
	accessToken: z.string().min(1),
	/** When the access token stops working, as GitLab said. Absent when it didn't say. */
	expiresAt: z.iso.datetime().optional(),
	/** Gets a new access token once this one ran out, without the user. GitLab hands out a new one with each. */
	refreshToken: z.string().min(1).optional(),
})
export type OauthSession = z.infer<typeof OauthSession>

/** The name of a GitLab's session in the gateway's credential store, one per site, such as `gitlab/gitlab.example.com/session`. */
export function sessionCredentialOf(site: string): string {
	return `${gitlabConnector}/${siteKey(site)}/session`
}

/** The session kept for `site`, or nothing when there is none, or what is kept isn't one, such as one from an older version. */
export async function readOauthSession(
	credentials: CredentialReader,
	site: string,
	abortSignal: AbortSignal,
): Promise<OauthSession | undefined> {
	const kept = await credentials.get(sessionCredentialOf(site), abortSignal)
	if (kept === undefined) return undefined
	try {
		const parsed = OauthSession.safeParse(JSON.parse(kept))
		return parsed.success ? parsed.data : undefined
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

/** The session `answer` starts, at `now`. */
export function sessionOf(answer: z.infer<typeof TokenAnswer>, now: Date): OauthSession {
	return {
		accessToken: answer.access_token,
		...(answer.expires_in === undefined ? {} : { expiresAt: duration({ seconds: answer.expires_in }).after(now).toISOString() }),
		...(answer.refresh_token === undefined ? {} : { refreshToken: answer.refresh_token }),
	}
}
