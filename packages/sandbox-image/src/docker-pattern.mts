/** Characters that make a path a pattern: the wildcards, a class, and the escape character. */
const patternCharacters = /[*?[\\]/

/** Characters a regular expression reads as something else than themselves. */
const regularExpressionCharacters = /[\\^$.*+?()[\]{}|]/g

/** What a pattern has to keep to, for the problem that names one that doesn't. */
export const patternRule =
	'a [ starts a class, such as [a-z], which is closed, in order, not empty and without a - at either end, and a \\ stands before another character'

/** What stands for any number of folders, or for everything, as a whole part of a pattern. */
const anyFolders = '**'

/** One `**` and its `/`, or several in a row, at the start of what's left of a pattern. */
const foldersInARow = /^(?:\*\*\/)+/

/**
 * Whether a path, with `/` between folders, is what the pattern `pattern` matches, as Docker reads
 * a `.dockerignore` rule on Linux: `*`, `?` and classes such as `[a-z]` within one name, also at a
 * `.` it starts with, `**` across folders, and `\` before a character that stands for itself. All
 * else stands for itself, parentheses and braces too, and upper and lower case differ. The same on
 * every machine. `undefined` when it isn't a pattern, as {@link patternRule} says.
 *
 * Our own, as neither package that comes near reads all of it as Docker does: `@balena/dockerignore`
 * takes `(`, `+` and `|` as regular expression syntax, and `picomatch` takes `(` and `{` as its own.
 * Docker's quirks are left out: there `|` or `^` next to a wildcard is regular expression syntax,
 * and a class can match a `/`.
 */
export function dockerPatternMatcher(pattern: string): ((relative: string) => boolean) | undefined {
	let source = ''
	let index = 0
	while (index < pattern.length) {
		const rest = pattern.slice(index)
		const part = patternPart(rest)
		if (part === undefined) return undefined
		source += part.source
		index += part.length
	}
	try {
		const expression = new RegExp(`^${source}$`, 'su')
		return (relative) => expression.test(relative)
	} catch {
		// A class with its range the wrong way around, such as [z-a].
		return undefined
	}
}

/**
 * The folder a pattern starts in: its first parts, up to the first with a wildcard, a class or an
 * escape. `''` when that is the first one, and the whole pattern when it's a plain path.
 */
export function patternStart(pattern: string): string {
	const parts = pattern.split('/')
	const firstPattern = parts.findIndex((part) => patternCharacters.test(part))
	return (firstPattern === -1 ? parts : parts.slice(0, firstPattern)).join('/')
}

/** A stretch of a pattern: how long it is, and the regular expression that matches the same. */
interface PatternPart {
	readonly length: number
	readonly source: string
}

/** What `rest` of a pattern starts with, or `undefined` when that breaks the {@link patternRule}. */
function patternPart(rest: string): PatternPart | undefined {
	const character = String.fromCodePoint(rest.codePointAt(0) ?? 0)
	if (rest.startsWith(anyFolders)) {
		// Several in a row match the same as one, and would only make a path that doesn't match slow.
		const [folders] = foldersInARow.exec(rest) ?? [anyFolders]
		const length = folders.length
		return { length, source: length === rest.length ? '.*' : '(?:.*/)?' }
	}
	if (character === '*') return { length: 1, source: '[^/]*' }
	if (character === '?') return { length: 1, source: '[^/]' }
	if (character === '[') return classPart(rest)
	if (character === '\\') {
		if (rest.length === 1) return undefined
		const escaped = String.fromCodePoint(rest.codePointAt(1) ?? 0)
		return { length: 1 + escaped.length, source: literal(escaped) }
	}
	return { length: character.length, source: literal(character) }
}

/**
 * A class of characters, such as `[abc]`, `[a-z]` or `[^a]`, with what's escaped in it. A `^` it starts
 * with always negates, so `[^]` is an empty class, not one with a `^` in it.
 */
const characterClass = /^\[(\^|(?!\^))((?:\\.|[^\]\\])+)\]/su

/** One character of a class, as written, or a `-` between two. */
const classCharacter = /\\(.)|(.)/gsu

/** A `-` at the start or the end of a class, where it makes no range: Docker refuses it. */
const looseDash = /^-|(?<!\\)-$/

/**
 * The class `rest` starts with, or `undefined` when it isn't closed, is empty or has a loose `-`. It
 * never matches a `/`, also when it's negated.
 */
function classPart(rest: string): PatternPart | undefined {
	const [whole, negated = '', content = ''] = characterClass.exec(rest) ?? []
	if (whole === undefined || looseDash.test(content)) return undefined
	const characters = content.replace(classCharacter, (_match, escaped: string | undefined, plain: string | undefined) => {
		// An escaped - is itself, where a plain one makes a range.
		if (escaped !== undefined) return escaped === '-' ? String.raw`\-` : literal(escaped)
		return plain === '-' ? '-' : literal(plain ?? '')
	})
	return { length: whole.length, source: `(?!/)[${negated}${characters}]` }
}

/** The regular expression that matches just `text`. */
function literal(text: string): string {
	return text.replace(regularExpressionCharacters, String.raw`\$&`)
}
