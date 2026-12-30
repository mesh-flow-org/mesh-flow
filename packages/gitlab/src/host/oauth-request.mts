import { z } from 'zod'

/** The scope the connector asks for: the REST API, which takes in reading and writing the repositories over git. */
export const oauthScope = 'api'

/** What GitLab's token endpoint answers while the user hasn't approved yet, or when it won't hand out tokens. */
export const TokenError = z.object({ error: z.string(), error_description: z.string().optional() })
export type TokenError = z.infer<typeof TokenError>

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
export function describedError({ error, error_description: description }: TokenError): string {
	return description === undefined ? error : `${error}: ${description}`
}

/** The most of a failure's body that goes into its error. */
const maxFailureTextCharacters = 200

/** What a failed answer said, briefly: its OAuth error, or its status and the start of its body. */
export async function failureOf(response: Response): Promise<string> {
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
