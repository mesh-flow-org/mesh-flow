import { duration, sleep, type Duration } from '@mesh-flow/duration'
import { unavailable, type ConnectorSignInContext } from '@mesh-flow/gateway'
import { z } from 'zod'
import { requestTimeout } from './gitlab-statuses.mts'
import { describedError, failureOf, formRequest, oauthScope, TokenError } from './oauth-request.mts'
import { sessionCredentialOf, sessionOf, TokenAnswer } from './oauth-session.mts'
import { untilAborted } from './until-aborted.mts'

/** What GitLab's device sign-in works with besides the sign-in's context. */
export interface DeviceSignInOptions {
	/** Sends the requests. Default: the global `fetch`. */
	readonly fetch?: typeof fetch
	/** The time now. Default: the clock. */
	readonly now?: () => Date
	/** Waits between looks for the approval. Default: `sleep`. */
	readonly wait?: (time: Duration, abortSignal: AbortSignal) => Promise<void>
}

/** The grant a device code is traded in with, as RFC 8628 names it. */
const deviceCodeGrant = 'urn:ietf:params:oauth:grant-type:device_code'

/** How often to look when GitLab doesn't say: RFC 8628's default. */
const defaultInterval = duration.of('5s')

/** How much longer to wait between looks after GitLab says to slow down: RFC 8628's step. */
const slowDownStep = duration.of('5s')

/** What GitLab answers when a device sign-in starts. */
const DeviceAuthorization = z.object({
	device_code: z.string().min(1),
	user_code: z.string().min(1),
	verification_uri: z.string().min(1),
	verification_uri_complete: z.string().min(1).optional(),
	/** In seconds. */
	expires_in: z.number().int().positive(),
	/** In seconds. */
	interval: z.number().int().positive().optional(),
})

/**
 * Signs the user in to the GitLab at `context.site` with OAuth's device flow, which GitLab has
 * from 17.3 on: it shows where to approve and the code to check, waits until the user approved,
 * and keeps the session in the credential store, under `gitlab/<site>/session`. Only the site's
 * client ID goes along, which isn't a secret.
 *
 * @throws When there is no site or client ID to sign in with, when the user denied the sign-in or
 * the code ran out before they approved, or when GitLab answered something else.
 */
export async function deviceSignIn(context: ConnectorSignInContext, options: DeviceSignInOptions = {}): Promise<void> {
	const { site, credentials, show, abortSignal } = context
	if (site === undefined) throw new Error('GitLab signs in to one site at a time: `mesh-flow login gitlab <site>`.')
	const { url, clientId } = site
	if (clientId === undefined)
		throw new Error(`The connection to ${url} has no client ID to sign in with: give one in gitlab.connect, or set a token instead.`)
	const send = options.fetch ?? fetch
	const now = options.now ?? (() => new Date())
	const wait = options.wait ?? sleep
	const started = await formRequest(send, `${url}/oauth/authorize_device`, { client_id: clientId, scope: oauthScope }, abortSignal)
	if (!started.ok) throw new Error(`GitLab at ${url} didn't start a sign-in: ${await failureOf(started)}`)
	const authorization = DeviceAuthorization.parse(await started.json())
	const expiresAt = duration({ seconds: authorization.expires_in }).after(now())
	show({ url: authorization.verification_uri_complete ?? authorization.verification_uri, code: authorization.user_code, expiresAt })
	let interval = authorization.interval === undefined ? defaultInterval : duration({ seconds: authorization.interval })
	const ranOut = () => new Error(`The sign-in to GitLab at ${url} ran out before it was approved. Sign in again.`)
	for (;;) {
		// Settles once the sign-in stops, also when a wait of its own doesn't.
		await untilAborted(wait(interval, abortSignal), abortSignal)
		const lookedAt = now()
		if (lookedAt >= expiresAt) throw ranOut()
		const asked = await lookForApproval(
			send,
			url,
			{ grant_type: deviceCodeGrant, device_code: authorization.device_code, client_id: clientId },
			duration.between(lookedAt, expiresAt),
			abortSignal,
		)
		// GitLab couldn't answer just now: the code still holds, so look again, as RFC 8628 has it.
		if (asked === undefined) continue
		const answer: unknown = await asked.json().catch(() => undefined)
		// The code ran out while its answer was read, which ends the read too.
		if (answer === undefined && now() >= expiresAt) throw ranOut()
		if (asked.ok) {
			const session = sessionOf(TokenAnswer.parse(answer), now(), clientId)
			await credentials.set(sessionCredentialOf(url), JSON.stringify(session), abortSignal)
			return
		}
		const refused = TokenError.safeParse(answer)
		const error = refused.success ? refused.data.error : undefined
		if (error === 'authorization_pending') continue
		if (error === 'slow_down') {
			interval = duration({ seconds: interval.to('s') + slowDownStep.to('s') })
			continue
		}
		if (error === 'expired_token') throw ranOut()
		if (error === 'access_denied') throw new Error(`The sign-in to GitLab at ${url} was denied.`)
		throw new Error(
			`GitLab at ${url} answered ${String(asked.status)} to the sign-in: ${refused.success ? describedError(refused.data) : 'no reason given'}`,
		)
	}
}

/**
 * Asks GitLab's token endpoint whether the user approved: its answer, or nothing when GitLab
 * couldn't answer just now, such as a dropped connection or a 503, or not while the code holds,
 * `codeHolds`.
 */
async function lookForApproval(
	send: typeof fetch,
	url: string,
	fields: Readonly<Record<string, string>>,
	codeHolds: Duration,
	abortSignal: AbortSignal,
): Promise<Response | undefined> {
	let response: Response
	try {
		response = await formRequest(send, `${url}/oauth/token`, fields, AbortSignal.any([abortSignal, codeHolds.toAbortSignal()]))
	} catch {
		abortSignal.throwIfAborted()
		return undefined
	}
	if (unavailable(response.status) || response.status === requestTimeout) {
		await response.body?.cancel()
		return undefined
	}
	return response
}
