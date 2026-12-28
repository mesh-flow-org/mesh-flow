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
 * The most steps a regular expression may compile to. The time a line takes grows with them, and a
 * short pattern can hold a hundred thousand, such as `\w{900}` a few dozen times. Ordinary
 * ones have under 100, so this leaves plenty of room.
 */
const maxPatternSteps = 2000

/**
 * Makes a matcher for lines. It runs on RE2, which takes time linear in the line: on JavaScript's
 * own regular expressions, a pattern an agent wrote could backtrack for hours, and nothing could
 * abort it.
 *
 * @throws When `query` is a regular expression RE2 can't read, or that's too large.
 */
export function lineMatcher({ query, regex, caseSensitive }: LineQuery): LineMatcher {
	const expression = regex ? RE2JS.translateRegExp(query) : RE2JS.quote(query)
	const pattern = RE2JS.compile(expression, caseSensitive ? 0 : RE2JS.CASE_INSENSITIVE)
	if (regex && pattern.programSize() > maxPatternSteps) throw new Error('it repeats too much, so use smaller counts such as {1,20}')
	return (line) => {
		// Most lines don't match, and `test` says so several times faster than a matcher does.
		if (!pattern.test(line)) return undefined
		const matcher = pattern.matcher(line)
		return matcher.find() ? matcher.start() : undefined
	}
}
