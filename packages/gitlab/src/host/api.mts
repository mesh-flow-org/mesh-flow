import {
	defaultFetchRetry,
	HostToolTransientError,
	retryingFetch,
	unauthorized,
	unavailable,
	type FetchRetryOptions,
	type HostToolContext,
} from '@mesh-flow/gateway'
import { z } from 'zod'
import { GitlabRequestError } from './request-error.mts'
import { sessionRefused, signInAgainError } from './sign-in-again-error.mts'
import { siteAccess, type ReadSiteAccess, type SiteAccessOptions } from './site-access.mts'

/** How the host half reaches GitLab. */
export interface GitlabApiOptions extends Pick<SiteAccessOptions, 'credentials' | 'gitlabComClientId'> {
	/** Sends the requests. Default: the global `fetch`. */
	readonly fetch?: typeof fetch
	/** How a read that GitLab didn't answer is tried again. Default: {@link defaultFetchRetry}. */
	readonly retry?: FetchRetryOptions
}

/** The most items GitLab hands back on one page of a list. */
const pageSize = 100

/** What a request to GitLab's REST API sends besides its method and path. */
export interface RequestOptions {
	readonly query?: Readonly<Record<string, string | number | boolean | undefined>>
	readonly body?: unknown
}

/** GitLab's REST API (`/api/v4`) for one host call, with its token and its signal. */
export interface GitlabClient {
	/** The GitLab's base URL, such as `https://gitlab.com`. */
	readonly url: string
	/** Sends a request and parses the answer with `schema`. */
	request<Schema extends z.ZodType>(method: string, path: string, schema: Schema, options?: RequestOptions): Promise<z.output<Schema>>
	/** Reads every page of a list, each item parsed with `item`. */
	all<Schema extends z.ZodType>(path: string, item: Schema, query?: RequestOptions['query']): Promise<z.output<Schema>[]>
	/** Reads the first page of a list, of `size` items at most, and whether there are more. */
	firstPage<Schema extends z.ZodType>(
		path: string,
		item: Schema,
		size: number,
		query?: RequestOptions['query'],
	): Promise<{ items: z.output<Schema>[]; more: boolean }>
	/** Sends a request whose answer has no body worth reading, such as a delete. */
	send(method: string, path: string, options?: RequestOptions): Promise<void>
}

/** A client for one call, to the GitLab at `site`, which has to be one the app declares. */
export type ApiClient = (context: HostToolContext, site: string) => Promise<GitlabClient>

/** A project's path as it goes in a URL: GitLab takes `group/project` encoded as one segment. */
export function projectSegment(project: string): string {
	return `/projects/${encodeURIComponent(project)}`
}

/**
 * Opens GitLab's REST API for host tools: every call checks its site is one the app declares, and
 * reads that site's token, or the session of its sign-in, through `readSiteAccess`, so a new token
 * counts at once. Reads are tried again when the connection drops or GitLab is briefly
 * unavailable (see {@link retryingFetch}), and a failure that may still pass after that is thrown
 * as transient, so a watch looks again later instead of failing.
 *
 * A client of the connector's own, not gitbeaker: gitbeaker can't take a call's abort signal, and
 * it retries writes, which can make a note or a merge request twice. `docs/decisions.md` has the
 * whole reasoning.
 */
export function gitlabApi(options: GitlabApiOptions = {}, readSiteAccess: ReadSiteAccess = siteAccess(options)): ApiClient {
	const send = retryingFetch(options.fetch ?? fetch, options.retry ?? defaultFetchRetry)
	return async (context, siteUrl) => {
		const site = await readSiteAccess(context, siteUrl)
		const base = `${site.url}/api/v4`
		/** The token the calls send: a renewed session's, once a call found the one before ended by the renewal. */
		let access = site
		const call = async (method: string, path: string, requestOptions: RequestOptions = {}, again = false): Promise<Response> => {
			const { query, body } = requestOptions
			const url = new URL(`${base}${path}`)
			for (const [name, value] of Object.entries(query ?? {})) if (value !== undefined) url.searchParams.set(name, String(value))
			let response: Response
			try {
				response = await send(url, {
					method,
					headers: {
						authorization: `Bearer ${access.token}`,
						accept: 'application/json',
						...(body === undefined ? {} : { 'content-type': 'application/json' }),
					},
					...(body === undefined ? {} : { body: JSON.stringify(body) }),
					signal: context.abortSignal,
				})
			} catch (error) {
				if (context.abortSignal.aborted) throw error
				throw new HostToolTransientError(`GitLab didn't answer ${method} ${path}.`, { cause: error })
			}
			if (response.ok) return response
			const message = `GitLab answered ${String(response.status)} to ${method} ${path}: ${await failureText(response)}`
			if (unavailable(response.status)) throw new HostToolTransientError(message)
			if (response.status === unauthorized && access.signedIn) {
				// A renewal while the call was on its way ends the access token it sent: once more with the new one.
				const current = await readSiteAccess(context, site.url)
				if (current.token !== access.token && !again) {
					access = current
					return call(method, path, requestOptions, true)
				}
				// A session GitLab ended before its time, such as one the user revoked: only a new sign-in helps.
				throw signInAgainError(site.url, sessionRefused)
			}
			throw new GitlabRequestError(message, response.status)
		}
		return Object.freeze<GitlabClient>({
			url: site.url,
			async request(method, path, schema, requestOptions) {
				const response = await call(method, path, requestOptions)
				return schema.parse(await response.json())
			},
			async all(path, item, query = {}) {
				const items: z.output<typeof item>[] = []
				for (let page: string | null = '1'; page !== null && page !== '';) {
					const response = await call('GET', path, { query: { ...query, per_page: pageSize, page } })
					items.push(...(await listOf(response, path)).map((entry) => item.parse(entry)))
					page = response.headers.get('x-next-page')
				}
				return items
			},
			async firstPage(path, item, size, query = {}) {
				const response = await call('GET', path, { query: { ...query, per_page: size, page: 1 } })
				const items = (await listOf(response, path)).map((entry) => item.parse(entry))
				return { items, more: (response.headers.get('x-next-page') ?? '') !== '' }
			},
			async send(method, path, requestOptions) {
				const response = await call(method, path, requestOptions)
				await response.body?.cancel()
			},
		})
	}
}

/** The entries of a list GitLab answered with. */
async function listOf(response: Response, path: string): Promise<unknown[]> {
	const listed = z.array(z.unknown()).safeParse(await response.json())
	if (!listed.success) throw new Error(`GitLab answered GET ${path} with something that isn't a list.`)
	return listed.data
}

/** The most of a failure's body that goes into its error, such as a proxy's whole error page. */
const maxFailureTextCharacters = 500

/** What GitLab said about a failure: its `message` or `error`, or the body as it is. */
async function failureText(response: Response): Promise<string> {
	const text = await response.text()
	try {
		const parsed: unknown = JSON.parse(text)
		if (typeof parsed === 'object' && parsed !== null) {
			const said: unknown = Reflect.get(parsed, 'message') ?? Reflect.get(parsed, 'error')
			if (said !== undefined) return typeof said === 'string' ? said : JSON.stringify(said)
		}
	} catch {
		// Not JSON, such as a proxy's error page: the text says what there is to say.
	}
	return text.slice(0, maxFailureTextCharacters)
}
