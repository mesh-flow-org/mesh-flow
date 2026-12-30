import { duration, sleep, type Duration } from '@mesh-flow/duration'
import type { ConnectorSignInContext } from '@mesh-flow/gateway'
import { z } from 'zod'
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

/** The scope the connector asks for: the REST API, which takes in reading and writing the repositories over git. */
export const oauthScope = 'api'

/** The grant a device code is traded in with, as RFC 8628 names it. */
const deviceCodeGrant = 'urn:ietf:params:oauth:grant-type:device_code'

/** When GitLab doesn't say how often to look, in seconds: RFC 8628's default. */
const defaultIntervalSeconds = 5

/** How many seconds longer to wait between looks after GitLab says to slow down: RFC 8628's step. */
const slowDownStepSeconds = 5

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

/** What GitLab's token endpoint answers while the user hasn't approved yet, or when it won't hand out tokens. */
export const TokenError = z.object({ error: z.string(), error_description: z.string().optional() })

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
	let intervalSeconds = authorization.interval ?? defaultIntervalSeconds
	for (;;) {
		// Settles once the sign-in stops, also when a wait of its own doesn't.
		await untilAborted(wait(duration({ seconds: intervalSeconds }), abortSignal), abortSignal)
		if (now() >= expiresAt) throw new Error(`The sign-in to GitLab at ${url} ran out before it was approved. Sign in again.`)
		const asked = await formRequest(
			send,
			`${url}/oauth/token`,
			{ grant_type: deviceCodeGrant, device_code: authorization.device_code, client_id: clientId },
			abortSignal,
		)
		const answer: unknown = await asked.json().catch(() => undefined)
		if (asked.ok) {
			const session = sessionOf(TokenAnswer.parse(answer), now())
			await credentials.set(sessionCredentialOf(url), JSON.stringify(session), abortSignal)
			return
		}
		const refused = TokenError.safeParse(answer)
		const error = refused.success ? refused.data.error : undefined
		if (error === 'authorization_pending') continue
		if (error === 'slow_down') {
			intervalSeconds += slowDownStepSeconds
			continue
		}
		if (error === 'expired_token') throw new Error(`The sign-in to GitLab at ${url} ran out before it was approved. Sign in again.`)
		if (error === 'access_denied') throw new Error(`The sign-in to GitLab at ${url} was denied.`)
		throw new Error(
			`GitLab at ${url} answered ${String(asked.status)} to the sign-in: ${refused.success ? describedError(refused.data) : 'no reason given'}`,
		)
	}
}

/** A POST of `fields` as a form, as OAuth's endpoints take them. */
export function formRequest(
	send: typeof fetch,
	url: string,
	fields: Readonly<Record<string, string>>,
	abortSignal: AbortSignal,
): Promise<Response> {
	return send(url, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
		body: new URLSearchParams(fields).toString(),
		signal: abortSignal,
	})
}

/** What an OAuth error says: its code, and its description when there is one. */
export function describedError({ error, error_description: description }: z.infer<typeof TokenError>): string {
	return description === undefined ? error : `${error}: ${description}`
}

/** The most of a failure's body that goes into its error. */
const maxFailureTextCharacters = 200

/** What a failed answer said, briefly. */
async function failureOf(response: Response): Promise<string> {
	const text = await response.text()
	let parsed: unknown
	try {
		parsed = JSON.parse(text)
	} catch {
		// Not JSON, such as a proxy's error page: the text says what there is to say.
	}
	const refused = TokenError.safeParse(parsed)
	return refused.success ? describedError(refused.data) : `${String(response.status)} ${text.slice(0, maxFailureTextCharacters)}`
}
