import { HostToolTransientError } from '@mesh-flow/gateway'
import { isApiError, isNetworkError, isRateLimitError, isServerError, type ApiError } from 'jira.js'
import { productNames, type Product } from '../atlassian-site.mts'
import { cloudCredentialNames } from './site.mts'

/** The answer to a request without credentials the product takes. */
const unauthorized = 401

/** The answer to a request the credentials may not make. */
const forbidden = 403

/** The answer to a request for something that isn't there, or that someone signed out may not see. */
const notFound = 404

/** The most of what the product said that goes into an error. */
const maxSaidCharacters = 300

/**
 * Whether a failure is one that may pass on another try: a dropped connection, a 5xx or a rate
 * limit. A network failure that won't, such as a host name that doesn't resolve or a bad
 * certificate, is a mistake in the settings, and doesn't.
 */
function mayPass(error: unknown): boolean {
	return (isNetworkError(error) && error.transient) || isServerError(error) || isRateLimitError(error)
}

/** A site a call goes to: where it is, and whether it takes the Atlassian account. */
interface CalledSite {
	readonly url: string
	readonly signedIn: (abortSignal: AbortSignal) => Promise<boolean>
}

/** The answers a site gives someone signed out, which may mean it didn't take the credentials. */
const maybeSignedOut: readonly number[] = [unauthorized, forbidden, notFound]

/**
 * Runs a call to the `product` at `site`. A failure that may pass, after the client's own retries,
 * comes back as a {@link HostToolTransientError}, so a caller that waits can look again later. An
 * answer the product refused comes back short: its status, what the product said when it said it
 * as JSON, never a whole HTML error page. A refusal that may mean the site didn't take the
 * credentials, such as Jira's "no such issue" to someone signed out, asks the site who the
 * credentials are, and when no one, says so and what to check. Anything else, such as an abort,
 * comes back as it is.
 */
export async function atlassianCall<Result>(
	product: Product,
	site: CalledSite,
	abortSignal: AbortSignal,
	call: () => Promise<Result>,
): Promise<Result> {
	try {
		return await call()
	} catch (error) {
		if (mayPass(error)) throw new HostToolTransientError(shortMessage(product, site.url, error), { cause: error })
		if (!isApiError(error)) throw error
		if (maybeSignedOut.includes(error.status) && !(await takesAccount(site, abortSignal)))
			throw new Error(signedOutMessage(product, site.url, error), { cause: error })
		throw new Error(shortMessage(product, site.url, error), { cause: error })
	}
}

/** Whether `site` takes the Atlassian account, or true when it can't tell, so the site's own answer stands. */
async function takesAccount(site: CalledSite, abortSignal: AbortSignal): Promise<boolean> {
	try {
		return await site.signedIn(abortSignal)
	} catch {
		abortSignal.throwIfAborted()
		return true
	}
}

/** What a call says when the site answered as to someone signed out: the credentials to check, and how. */
function signedOutMessage(product: Product, url: string, error: ApiError): string {
	const name = productNames[product]
	const { email, token } = cloudCredentialNames
	return (
		`${name} at ${url} doesn't take the Atlassian account, so it answered ${String(error.status)} as to someone signed out. ` +
		`Check that \`${email}\` is the email the account signs in with, and that \`${token}\` is an API token of that account, made without scopes, ` +
		`that hasn't expired or been revoked. Test them with \`curl -u EMAIL:TOKEN ${url}/rest/api/${product === 'jira' ? '3/myself' : 'user/current'}\`, ` +
		`and set them with \`mesh-flow credential set ${email}\` and \`mesh-flow credential set ${token}\`.`
	)
}

/** What a failed call says: the product's answer, and what to check when it refused the credentials. */
function shortMessage(product: Product, url: string, error: unknown): string {
	if (!isApiError(error)) return error instanceof Error ? error.message : String(error)
	const name = productNames[product]
	const said = saidIn(error.body)
	const answer = `${name} at ${url} answered ${String(error.status)} ${error.statusText}`.trimEnd()
	const message = said === undefined ? `${answer}.` : `${answer}: ${said}`
	if (error.status !== unauthorized && error.status !== forbidden) return message
	return `${message} Check that ${url} is the address of your ${name}, and that the Atlassian account (\`${cloudCredentialNames.email}\`, \`${cloudCredentialNames.token}\`) can read ${name} there.`
}

/** What an Atlassian product said in a JSON error body, such as `{ message }` or Jira's `{ errorMessages }`. */
function saidIn(body: unknown): string | undefined {
	if (typeof body !== 'object' || body === null) return undefined
	const message: unknown = Reflect.get(body, 'message')
	if (typeof message === 'string') return shortened(message)
	const errorMessages: unknown = Reflect.get(body, 'errorMessages')
	if (Array.isArray(errorMessages)) return shortened(errorMessages.filter((entry): entry is string => typeof entry === 'string').join(' '))
	return undefined
}

/** `said` without the space around it and cut to {@link maxSaidCharacters}, or nothing when it says nothing. */
function shortened(said: string): string | undefined {
	const trimmed = said.trim()
	return trimmed === '' ? undefined : trimmed.slice(0, maxSaidCharacters)
}
