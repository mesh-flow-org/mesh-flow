/** A variable at the start of a text: `${NAME}`, `${NAME:-word}`, `${NAME:+word}` or `$NAME`. */
const variablePattern = /^\$(?:\{(\w+)(?::([-+])([^}]*))?\}|(\w+))/

/** The characters a backslash escapes inside double quotes; before any other it stays. */
const escapedInDoubleQuotes = new Set(['"', '$', '\\'])

/**
 * A Dockerfile value as a Docker build reads it, with its variables replaced by their values:
 * `$NAME` and `${NAME}`, which are empty when not set, `${NAME:-word}` (`word` when not set or
 * empty) and `${NAME:+word}` (`word` when set and not empty). Single quotes keep what's in them as
 * it is, double quotes still expand variables, and a backslash escapes the character after it, inside
 * double quotes only a `"`, `$` or `\`. The quotes and those backslashes are taken out.
 */
export function expandVariables(text: string, variables: Readonly<Record<string, string>>): string {
	let expanded = ''
	let quote: "'" | '"' | undefined
	let index = 0
	while (index < text.length) {
		const character = text.charAt(index)
		const next = text.charAt(index + 1)
		if (quote === "'") {
			if (character === "'") quote = undefined
			else expanded += character
			index += 1
		} else if (character === "'" && quote === undefined) {
			quote = "'"
			index += 1
		} else if (character === '"') {
			quote = quote === '"' ? undefined : '"'
			index += 1
		} else if (character === '\\' && next !== '') {
			expanded += quote === '"' && !escapedInDoubleQuotes.has(next) ? character + next : next
			index += 2
		} else {
			const variable = character === '$' ? variablePattern.exec(text.slice(index)) : null
			expanded += variable === null ? character : valueOf(variable, variables)
			index += variable === null ? 1 : variable[0].length
		}
	}
	return expanded
}

/** What a matched {@link variablePattern} expands to. */
function valueOf(variable: RegExpExecArray, variables: Readonly<Record<string, string>>): string {
	const [, braced, modifier, word = '', bare] = variable
	const name = braced ?? bare ?? ''
	const value = Object.hasOwn(variables, name) ? (variables[name] ?? '') : ''
	if (modifier === '-') return value === '' ? word : value
	if (modifier === '+') return value === '' ? '' : word
	return value
}
