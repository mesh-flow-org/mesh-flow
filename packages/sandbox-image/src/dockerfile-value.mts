/** What a variable in a Dockerfile value is, when it's set, unset or empty. */
interface Variable {
	readonly name: string
	/** What stands behind the name in `${NAME…}`, if anything: when `word` is taken, and for what. */
	readonly modifier: ValueModifier | undefined
	readonly word: readonly ValuePart[]
}

/** A stretch of a Dockerfile value: text as it is, or a variable. */
type ValuePart = string | Variable

/** `-` takes the word for a variable that isn't set, `+` for one that is; with a `:`, an empty one counts as not set. */
type ValueModifier = '-' | '+' | ':-' | ':+'

/** A stretch that was read, and where the text goes on, or why it can't be read. */
type Reading<Value> =
	| { readonly success: true; readonly value: Value; readonly end: number }
	| { readonly success: false; readonly problem: string }

/** The name of a variable, with letters of any alphabet, or a number such as `1`, which no build sets. */
const variableName = String.raw`[\p{L}_][\p{L}\p{Nd}_]*|\p{Nd}+`

/** `$NAME`. */
const bareVariable = new RegExp(String.raw`^\$(${variableName})`, 'u')

/** The start of `${NAME}`, `${NAME-word}`, `${NAME+word}`, `${NAME:-word}` or `${NAME:+word}`, up to the word. */
const bracedVariable = new RegExp(String.raw`^\$\{(${variableName})(?:\}|(:?[-+]))`, 'u')

/** A `$` before one of these is a parameter of the shell's, such as `$$`, and not a dollar sign. */
const shellParameter = /^\$[@*#?$!-]/

/** The characters a backslash escapes inside double quotes; before any other it stays. */
const escapedInDoubleQuotes = new Set(['"', '$', '\\'])

/** A word of an instruction as Docker splits them: a space in it is quoted or escaped. */
const singleWord = /^(?:\\(?:.|$)|'[^']*'|"(?:\\.|[^"\\])*"|[^\s'"\\])*$/su

/** Whether Docker reads `text`, the value of a `NAME=value`, as one word, rather than ending it at a space. */
export function isSingleWord(text: string): boolean {
	return singleWord.test(text)
}

/** Why a Docker build and this one would read the value `text` differently, or `undefined` when they don't. */
export function dockerfileValueProblem(text: string): string | undefined {
	const reading = readParts(text, 0)
	return reading.success ? undefined : reading.problem
}

/**
 * A Dockerfile value as a Docker build reads it, with its variables replaced by their values:
 * `$NAME` and `${NAME}`, which are empty when not set, `${NAME:-word}` (`word` when not set or
 * empty) and `${NAME:+word}` (`word` when set and not empty), or without the `:`, when an empty one
 * counts as set. Single quotes keep what's in them as it is, double quotes still expand variables, and
 * a backslash escapes the character after it, inside double quotes only a `"`, `$` or `\`. The quotes
 * and those backslashes are taken out. Throws for a value with a {@link dockerfileValueProblem}, which
 * `readDockerfile` refuses.
 */
export function expandDockerfileValue(text: string, variables: Readonly<Record<string, string>>): string {
	const reading = readParts(text, 0)
	if (!reading.success) throw new Error(reading.problem)
	return expandParts(reading.value, variables)
}

function expandParts(parts: readonly ValuePart[], variables: Readonly<Record<string, string>>): string {
	return parts.map((part) => (typeof part === 'string' ? part : valueOf(part, variables))).join('')
}

function valueOf({ name, modifier, word }: Variable, variables: Readonly<Record<string, string>>): string {
	const value = Object.hasOwn(variables, name) ? variables[name] : undefined
	if (modifier === undefined) return value ?? ''
	const isSet = value !== undefined && (value !== '' || !modifier.startsWith(':'))
	if (modifier.endsWith('+')) return isSet ? expandParts(word, variables) : ''
	return isSet ? value : expandParts(word, variables)
}

/** Reads `text` from `start` to its end, or to the `}` that ends the word of a variable when `isWord`. */
function readParts(text: string, start: number, isWord = false): Reading<readonly ValuePart[]> {
	const parts: ValuePart[] = []
	let quote: "'" | '"' | undefined
	let index = start
	while (index < text.length) {
		const character = text.charAt(index)
		const next = text.charAt(index + 1)
		if (quote === "'") {
			if (character === "'") quote = undefined
			else parts.push(character)
			index += 1
		} else if (character === '}' && isWord && quote === undefined) {
			return { success: true, value: parts, end: index + 1 }
		} else if (character === "'" && quote === undefined) {
			quote = "'"
			index += 1
		} else if (character === '"') {
			quote = quote === '"' ? undefined : '"'
			index += 1
		} else if (character === '\\') {
			// At the very end it escapes nothing, and is left out.
			parts.push(quote === '"' && !escapedInDoubleQuotes.has(next) ? character + next : next)
			index += 2
		} else if (character === '$') {
			const variable = readVariable(text, index)
			if (!variable.success) return variable
			parts.push(variable.value)
			index = variable.end
		} else {
			parts.push(character)
			index += 1
		}
	}
	if (quote !== undefined) return { success: false, problem: `a ${quote} isn't closed.` }
	if (isWord) return { success: false, problem: 'a ${ has no } that ends it.' }
	return { success: true, value: parts, end: index }
}

/** Reads the variable at the `$` at `start`, or a `$` before anything else, which is itself. */
function readVariable(text: string, start: number): Reading<ValuePart> {
	const rest = text.slice(start)
	const [bare, bareName] = bareVariable.exec(rest) ?? []
	if (bare !== undefined && bareName !== undefined)
		return { success: true, value: { name: bareName, modifier: undefined, word: [] }, end: start + bare.length }
	const [braced, name, modifier] = bracedVariable.exec(rest) ?? []
	if (braced !== undefined && name !== undefined) {
		const end = start + braced.length
		if (!isModifier(modifier)) return { success: true, value: { name, modifier: undefined, word: [] }, end }
		const word = readParts(text, end, true)
		return word.success ? { success: true, value: { name, modifier, word: word.value }, end: word.end } : word
	}
	if (rest.startsWith('${'))
		return { success: false, problem: 'a variable is $NAME, ${NAME}, ${NAME:-word} or ${NAME:+word}, and nothing else in braces.' }
	const [parameter] = shellParameter.exec(rest) ?? []
	if (parameter !== undefined) return { success: false, problem: `${parameter} means nothing in a build: write \\$ for a dollar sign.` }
	return { success: true, value: '$', end: start + 1 }
}

function isModifier(text: string | undefined): text is ValueModifier {
	return text === '-' || text === '+' || text === ':-' || text === ':+'
}
