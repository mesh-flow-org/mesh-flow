import { RE2JS } from 're2js'

/** What to look for in a line. */
export interface LineQuery {
	readonly query: string
	/** Whether `query` is a regular expression, not plain text. */
	readonly regex: boolean
	readonly caseSensitive: boolean
}

/** Where in a line the query first matches, or nothing when it doesn't. */
export type LineMatcher = (line: string) => number | undefined

/**
 * Makes a matcher for lines. Regular expressions run on RE2, which takes time linear in the line: on
 * JavaScript's own, a pattern an agent wrote could backtrack for hours, and nothing could abort it.
 *
 * @throws When `query` is a regular expression RE2 can't read.
 */
export function lineMatcher({ query, regex, caseSensitive }: LineQuery): LineMatcher {
	if (regex) {
		const pattern = RE2JS.compile(RE2JS.translateRegExp(query), caseSensitive ? 0 : RE2JS.CASE_INSENSITIVE)
		return (line) => {
			const matcher = pattern.matcher(line)
			return matcher.find() ? matcher.start() : undefined
		}
	}
	const wanted = caseSensitive ? query : query.toLowerCase()
	return (line) => {
		const at = (caseSensitive ? line : line.toLowerCase()).indexOf(wanted)
		return at === -1 ? undefined : at
	}
}

/** What's wrong with a regular expression, or nothing when it's fine. */
export function regexProblem(query: string): string | undefined {
	try {
		lineMatcher({ query, regex: true, caseSensitive: true })
		return undefined
	} catch (error) {
		return error instanceof Error ? error.message : String(error)
	}
}
