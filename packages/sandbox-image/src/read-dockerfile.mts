import { Arg, Copy, DockerfileParser, Env, ModifiableInstruction, Run, type Instruction, type Property } from 'dockerfile-ast'
import type { Dockerfile, DockerfileStep } from './dockerfile.mts'
import { dockerfileLines, endsInTwoBackslashes, joinContinuations, textIn, type DockerfileRange } from './dockerfile-text.mts'
import { dockerfileValueProblem, isSingleWord } from './dockerfile-value.mts'

/** What {@link readDockerfile} makes of a Dockerfile: the file, or each line it can't take. */
export type DockerfileReading =
	| { readonly success: true; readonly dockerfile: Dockerfile }
	| { readonly success: false; readonly problems: readonly string[] }

/** Why the instructions that start or stop a container are left out. */
const startsItself = 'mesh-flow starts the sandbox itself'

/** Why the instructions that only describe an image are left out. */
const describesOnly = 'labels mean nothing to a sandbox'

/**
 * Why each instruction outside the subset is left out. E2B builds a template from a Dockerfile with
 * only `FROM`, `RUN`, `COPY`, `ADD`, `WORKDIR`, `USER`, `ENV`, `ARG`, `CMD` and `ENTRYPOINT`, and the
 * other backends keep to the same, so an app's sandbox is the same on all of them.
 */
const leftOut: Readonly<Record<string, string>> = {
	ADD: 'use COPY: ADD unpacks archives and fetches URLs, which not every backend does',
	CMD: startsItself,
	ENTRYPOINT: startsItself,
	EXPOSE: 'a sandbox has no network',
	VOLUME: 'a sandbox keeps its disk as it is',
	HEALTHCHECK: startsItself,
	STOPSIGNAL: startsItself,
	ONBUILD: 'the image is only used as a sandbox',
	SHELL: 'RUN always uses /bin/sh',
	LABEL: describesOnly,
	MAINTAINER: describesOnly,
}

/**
 * Reads a Dockerfile, as text, into its base image and steps, or into the problems with it: every
 * line outside the subset that every sandbox backend builds the same, with why.
 *
 * The subset is one `FROM` without flags, a stage name or variables; `RUN` without flags or
 * heredocs; `COPY` without flags, heredocs, quotes, escapes or variables, of paths in the build
 * context; and `WORKDIR`, `USER`, `ENV` and `ARG`, with variables as `$NAME`, `${NAME}`, `${NAME:-word}` and
 * `${NAME:+word}`. No parser directives such as `# syntax=`,
 * and no line that ends in two backslashes.
 *
 * ```ts
 * const reading = readDockerfile(await readFile('Dockerfile', 'utf8'))
 * if (!reading.success) throw new Error(reading.problems.join('\n'))
 * console.log(reading.dockerfile.base)
 * ```
 */
export function readDockerfile(text: string): DockerfileReading {
	const parsed = DockerfileParser.parse(text)
	const lines = dockerfileLines(text)
	const problems: string[] = [...directiveProblems(parsed), ...doubleBackslashProblems(lines)]
	let base: string | undefined
	let sawFrom = false
	const steps: DockerfileStep[] = []
	for (const instruction of parsed.getInstructions()) {
		const line = instruction.getRange().start.line + 1
		const keyword = instruction.getKeyword()
		const addProblem = (message: string) => problems.push(`line ${String(line)}: ${message}`)
		const reason = leftOut[keyword]
		if (reason !== undefined) {
			addProblem(`${keyword} isn't supported: ${reason}.`)
			continue
		}
		if (keyword === 'FROM') {
			const image = fromImage(instruction)
			const isSecondFrom = sawFrom
			sawFrom = true
			if (isSecondFrom) addProblem("only one FROM is supported: multi-stage builds aren't.")
			else if (typeof image === 'string') base = image
			else addProblem(image.problem)
			continue
		}
		if (!sawFrom) {
			// ARG before FROM sets a variable only FROM can use, and FROM takes no variables.
			addProblem(`${keyword} comes before FROM.`)
			continue
		}
		const instructionSteps = stepsOf(instruction, keyword, line, lines)
		if ('problem' in instructionSteps) addProblem(instructionSteps.problem)
		else steps.push(...instructionSteps)
	}
	if (!sawFrom) problems.push('there is no FROM.')
	if (base === undefined || problems.length > 0) return { success: false, problems }
	return { success: true, dockerfile: { base, steps } }
}

/** The parser directives Docker knows. Any other comment with a `=` in it is only a comment. */
const parserDirectives: readonly string[] = ['syntax', 'escape', 'check']

/** Why each parser directive at the top of the file is refused. */
function directiveProblems(parsed: ReturnType<typeof DockerfileParser.parse>): string[] {
	return parsed.getDirectives().flatMap((directive) => {
		const name = directive.getName()
		if (!parserDirectives.includes(name.toLowerCase())) return []
		const line = directive.getRange().start.line + 1
		return [`line ${String(line)}: parser directives such as # ${name}= aren't supported.`]
	})
}

/**
 * Why each line that ends in two backslashes is refused: Docker ends the instruction there, while
 * the parser goes on to the next line, so that instruction would be lost in this one.
 */
function doubleBackslashProblems(lines: readonly string[]): string[] {
	return lines.flatMap((text, index) =>
		endsInTwoBackslashes(text) ? [`line ${String(index + 1)}: a line can't end in two backslashes: Docker doesn't continue it.`] : [],
	)
}

type Problem = { readonly problem: string }

/** Characters that mean a `COPY` path or a variable's name is quoted, escaped or holds a variable. */
const quoteEscapeOrVariable = /["'$\\]/

/** The image a `FROM` names, or why it's outside the subset. */
function fromImage(instruction: Instruction): string | Problem {
	const [image, ...rest] = instruction.getArguments().map((argument) => argument.getValue())
	if (flagNames(instruction).length > 0) return { problem: 'FROM takes no flags, such as --platform.' }
	if (rest.length > 0) return { problem: "FROM takes only an image: stage names (AS) are for multi-stage builds, which aren't supported." }
	if (image === undefined) return { problem: 'FROM names no image.' }
	if (image.includes('$')) return { problem: 'FROM takes no variables: name the image itself.' }
	return image
}

/**
 * The steps an instruction after `FROM` makes, or why it's outside the subset. Values are as
 * written, with their quotes and escapes, which the build reads as it expands their variables.
 */
function stepsOf(instruction: Instruction, keyword: string, line: number, lines: readonly string[]): readonly DockerfileStep[] | Problem {
	const content = argumentsText(instruction, lines)
	const asWritten = (range: DockerfileRange) => joinContinuations(textIn(lines, range))
	/** Whether a variable's value comes after a `=`, and not after a space. */
	const isAssigned = (property: Property) => {
		const { end } = property.getNameRange()
		return lines[end.line]?.charAt(end.character) === '='
	}
	switch (keyword) {
		case 'RUN': {
			const [flag] = flagNames(instruction)
			if (flag !== undefined) return { problem: `RUN takes no flags, such as --${flag}.` }
			if (hasHeredoc(instruction)) return { problem: 'RUN takes no heredocs: write the commands on the line.' }
			const command = execForm(content)
			if (command === undefined) return { problem: 'RUN as a JSON array takes only strings.' }
			if (command.length === 0) return { problem: 'RUN has no command.' }
			return [{ kind: 'run', command, line }]
		}
		case 'COPY': {
			const [flag] = flagNames(instruction)
			if (flag !== undefined) return { problem: copyFlagProblem(flag) }
			if (hasHeredoc(instruction)) return { problem: 'COPY takes no heredocs: copy a file of the build context.' }
			const paths = execForm(content) ?? []
			const listed = typeof paths === 'string' ? paths.split(/\s+/).filter((part) => part !== '') : paths
			if (listed.some((part) => quoteEscapeOrVariable.test(part)))
				return { problem: 'COPY takes no quotes, escapes or variables: name the paths themselves.' }
			const destination = listed.at(-1)
			if (listed.length < 2 || destination === undefined) return { problem: 'COPY needs a source and a destination.' }
			return [{ kind: 'copy', sources: listed.slice(0, -1), destination, line }]
		}
		case 'WORKDIR':
			if (content === '') return { problem: 'WORKDIR names no folder.' }
			return valueProblem('WORKDIR', content) ?? [{ kind: 'workdir', path: content, line }]
		case 'USER':
			if (content === '') return { problem: 'USER names no user.' }
			return valueProblem('USER', content) ?? [{ kind: 'user', user: content, line }]
		case 'ENV': {
			const variables: Record<string, string> = {}
			const properties = instruction instanceof Env ? instruction.getProperties() : []
			for (const property of properties) {
				const name = property.getName()
				const valueRange = property.getValueRange()
				if (name === '') return { problem: 'ENV names each variable it sets, such as NAME=value.' }
				if (valueRange === null) return { problem: `ENV gives each variable a value: give ${name} one, such as ${name}=value.` }
				const value = asWritten(valueRange)
				const problem =
					nameProblem('ENV', name) ?? valueProblem('ENV', value) ?? (isAssigned(property) ? wordProblem('ENV', name, value) : undefined)
				if (problem !== undefined) return problem
				variables[name] = value
			}
			return Object.keys(variables).length === 0 ? { problem: 'ENV sets no variable.' } : [{ kind: 'env', variables, line }]
		}
		case 'ARG': {
			const properties = instruction instanceof Arg ? instruction.getProperties() : []
			if (properties.length === 0) return { problem: 'ARG names no variable.' }
			if (properties.some((property) => property.getName() === '')) return { problem: 'ARG names each variable, such as NAME=default.' }
			// The parser takes what comes after as the first one's value, as in the old form of ENV.
			const unassigned = properties.find((property) => property.getValueRange() !== null && !isAssigned(property))
			if (unassigned !== undefined)
				return { problem: `ARG ${unassigned.getName()} is followed by another name: give each its own ARG line.` }
			const buildArguments = properties.map((property) => {
				const valueRange = property.getValueRange()
				return { name: property.getName(), defaultValue: valueRange === null ? undefined : asWritten(valueRange) }
			})
			for (const { name, defaultValue = '' } of buildArguments) {
				const problem = nameProblem('ARG', name) ?? valueProblem('ARG', defaultValue) ?? wordProblem('ARG', name, defaultValue)
				if (problem !== undefined) return problem
			}
			return buildArguments.map((buildArgument) => ({ kind: 'arg', ...buildArgument, line }))
		}
		default:
			return { problem: `${keyword} isn't an instruction mesh-flow knows.` }
	}
}

/** Why the name of a variable that `keyword` sets is refused, if it is. */
function nameProblem(keyword: string, name: string): Problem | undefined {
	if (!quoteEscapeOrVariable.test(name)) return undefined
	return { problem: `${keyword} takes no quotes, escapes or variables in the name of a variable, such as ${name}.` }
}

/**
 * Why the value of a `NAME=value` is refused, if Docker ends it sooner than the parser does. The two
 * read `\'` differently, so the parser can take the variables after it as part of this value, and
 * they would never be set. The old `ENV NAME some text` isn't checked: its value may have spaces.
 */
function wordProblem(keyword: string, name: string, value: string): Problem | undefined {
	if (isSingleWord(value)) return undefined
	return {
		problem: `${keyword} ${name}=${value} can't be read for certain: put the value in double quotes, with each backslash in it doubled.`,
	}
}

/** Why a value of `keyword`'s is refused, if it is. */
function valueProblem(keyword: string, value: string): Problem | undefined {
	const problem = dockerfileValueProblem(value)
	return problem === undefined ? undefined : { problem: `${keyword} ${value} can't be read: ${problem}` }
}

/** Why a `COPY` with the flag `flag` is refused, and what to write instead. */
function copyFlagProblem(flag: string): string {
	if (flag === 'from') return "COPY takes no --from: it copies from another stage, and multi-stage builds aren't supported."
	if (flag === 'chown' || flag === 'chmod') return `COPY takes no --${flag}: set the owner and mode with a RUN after it.`
	return `COPY takes no flags, such as --${flag}.`
}

/** A JSON array of strings, `undefined` for one with anything else, or the text when it's no array. */
function execForm(content: string): string | readonly string[] | undefined {
	if (!content.trimStart().startsWith('[')) return content
	try {
		const parsed: unknown = JSON.parse(content)
		if (Array.isArray(parsed) && parsed.every((part) => typeof part === 'string')) return parsed
		return undefined
	} catch {
		// Docker runs text that isn't valid JSON with the shell, as written.
		return content
	}
}

/**
 * An instruction's arguments as one line, as a Docker build reads them: after its keyword and
 * flags, its continued lines joined, without the comment lines between them.
 */
function argumentsText(instruction: Instruction, lines: readonly string[]): string {
	const flags = instruction instanceof ModifiableInstruction ? instruction.getFlags() : []
	const start = flags.at(-1)?.getRange().end ?? instruction.getInstructionRange().end
	return joinContinuations(textIn(lines, { start, end: instruction.getRange().end })).trim()
}

/** The names of an instruction's flags, such as `mount` for `--mount`, without the dashes. */
function flagNames(instruction: Instruction): readonly string[] {
	return instruction instanceof ModifiableInstruction ? instruction.getFlags().map((flag) => flag.getName()) : []
}

/** Whether a `RUN` or `COPY` has a heredoc, such as `<<EOF`. */
function hasHeredoc(instruction: Instruction): boolean {
	return (instruction instanceof Run || instruction instanceof Copy) && instruction.getHeredocs().length > 0
}
