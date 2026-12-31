import { HostToolTransientError } from '@mesh-flow/gateway'
import { isApiError, isNetworkError, isRateLimitError, isServerError } from 'jira.js'
import { productNames, type Product } from '../atlassian-site.mts'
import { cloudCredentialNames } from './site.mts'

/** The answer to a request without credentials the product takes. */
const unauthorized = 401

/** The answer to a request the credentials may not make. */
const forbidden = 403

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

/**
 * Runs a call to the `product` at `url`. A failure that may pass, after the client's own retries,
 * comes back as a {@link HostToolTransientError}, so a caller that waits can look again later. An
 * answer the product refused comes back short: its status, what the product said when it said it
 * as JSON, and what to check for a refused sign-in, never a whole HTML error page. Anything else,
 * such as an abort, comes back as it is.
 */
export async function atlassianCall<Result>(product: Product, url: string, call: () => Promise<Result>): Promise<Result> {
	try {
		return await call()
	} catch (error) {
		if (mayPass(error)) throw new HostToolTransientError(shortMessage(product, url, error), { cause: error })
		if (isApiError(error)) throw new Error(shortMessage(product, url, error), { cause: error })
		throw error
	}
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
