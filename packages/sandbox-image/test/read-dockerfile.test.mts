import { describe, expect, test } from 'vitest'
import { readDockerfile } from '../src/read-dockerfile.mts'

describe('readDockerfile', () => {
	test('reads the base image and every step, in order', () => {
		// Arrange
		const text = [
			'# The sandbox image.',
			'FROM node:26-bookworm',
			'ARG CHANNEL=10.0',
			'ENV DOTNET_ROOT=/usr/share/dotnet \\',
			'	DOTNET_NOLOGO=1',
			'RUN apt-get update \\',
			'	&& apt-get install --yes libicu72',
			'RUN ["dotnet", "--info"]',
			'COPY tools/ setup.sh /opt/setup/',
			'WORKDIR /workspace',
			'USER node',
		].join('\n')

		// Act
		const reading = readDockerfile(text)

		// Assert
		expect(reading).toEqual({
			success: true,
			dockerfile: {
				base: 'node:26-bookworm',
				steps: [
					{ kind: 'arg', name: 'CHANNEL', defaultValue: '10.0', line: 3 },
					{ kind: 'env', variables: { DOTNET_ROOT: '/usr/share/dotnet', DOTNET_NOLOGO: '1' }, line: 4 },
					{ kind: 'run', command: 'apt-get update \t&& apt-get install --yes libicu72', line: 6 },
					{ kind: 'run', command: ['dotnet', '--info'], line: 8 },
					{ kind: 'copy', sources: ['tools/', 'setup.sh'], destination: '/opt/setup/', line: 9 },
					{ kind: 'workdir', path: '/workspace', line: 10 },
					{ kind: 'user', user: 'node', line: 11 },
				],
			},
		})
	})

	test('names every line outside the subset, with why', () => {
		// Arrange
		const text = [
			'# syntax=docker/dockerfile:1',
			'FROM --platform=linux/amd64 node:26 AS build',
			'RUN --mount=type=cache,target=/root/.npm npm ci',
			'COPY --from=build /app /app',
			'ADD https://example.com/tool.tgz /opt/',
			'CMD ["node"]',
			'FROM node:26-slim',
		].join('\n')

		// Act
		const reading = readDockerfile(text)

		// Assert
		expect(reading).toEqual({
			success: false,
			problems: [
				"line 1: parser directives such as # syntax= aren't supported.",
				'line 2: FROM takes no flags, such as --platform.',
				'line 3: RUN takes no flags, such as --mount.',
				"line 4: COPY takes no --from: it copies from another stage, and multi-stage builds aren't supported.",
				"line 5: ADD isn't supported: use COPY: ADD unpacks archives and fetches URLs, which not every backend does.",
				"line 6: CMD isn't supported: mesh-flow starts the sandbox itself.",
				"line 7: only one FROM is supported: multi-stage builds aren't.",
			],
		})
	})

	test('refuses heredocs, --chown and variables in COPY', () => {
		// Arrange
		const text = ['FROM node:26', 'RUN <<EOT', 'echo hi', 'EOT', 'COPY --chown=node:node app /app', 'COPY $SOURCE /app'].join('\n')

		// Act
		const reading = readDockerfile(text)

		// Assert
		expect(reading).toEqual({
			success: false,
			problems: [
				'line 2: RUN takes no heredocs: write the commands on the line.',
				'line 5: COPY takes no --chown: set the owner and mode with a RUN after it.',
				'line 6: COPY takes no quotes, escapes or variables: name the paths themselves.',
			],
		})
	})

	test('takes a first comment with a = in it as a comment, and refuses a real directive after it', () => {
		// Arrange
		const commented = '# version=1\n# my note = something\nFROM node:26\n'
		const directed = '# version=1\n# Syntax=docker/dockerfile:1\nFROM node:26\n'

		// Act
		const readings = [readDockerfile(commented), readDockerfile(directed)]

		// Assert
		expect(readings).toEqual([
			{ success: true, dockerfile: { base: 'node:26', steps: [] } },
			{ success: false, problems: ["line 2: parser directives such as # Syntax= aren't supported."] },
		])
	})

	test('refuses a line that ends in two backslashes, which Docker does not continue, except a comment', () => {
		// Arrange
		const text = ['FROM node:26', '# a path: C:\\\\', 'RUN echo a \\\\', 'RUN echo b'].join('\n')

		// Act
		const reading = readDockerfile(text)

		// Assert
		expect(reading).toEqual({
			success: false,
			problems: ["line 3: a line can't end in two backslashes: Docker doesn't continue it."],
		})
	})

	test('refuses a stage name and a variable in FROM', () => {
		// Arrange
		const named = 'FROM node:26 AS sandbox\n'
		const variable = 'FROM node:${VERSION}\n'

		// Act
		const readings = [readDockerfile(named), readDockerfile(variable)]

		// Assert
		expect(readings).toEqual([
			{
				success: false,
				problems: ["line 1: FROM takes only an image: stage names (AS) are for multi-stage builds, which aren't supported."],
			},
			{ success: false, problems: ['line 1: FROM takes no variables: name the image itself.'] },
		])
	})

	test('needs a FROM before anything else', () => {
		// Arrange
		const text = 'RUN echo hi\n'

		// Act
		const reading = readDockerfile(text)

		// Assert
		expect(reading).toEqual({ success: false, problems: ['line 1: RUN comes before FROM.', 'there is no FROM.'] })
	})

	test('leaves comment lines out of a continued RUN, also indented ones', () => {
		// Arrange
		const text = ['FROM node:26-slim', 'RUN apt-get install \\', '    # a tool for downloads', '  curl'].join('\n')

		// Act
		const reading = readDockerfile(text)

		// Assert
		expect(reading).toEqual({
			success: true,
			dockerfile: { base: 'node:26-slim', steps: [{ kind: 'run', command: 'apt-get install   curl', line: 2 }] },
		})
	})

	test('keeps the quotes and escapes of ENV and ARG values, for the build to read as it expands them', () => {
		// Arrange
		const text = ['FROM node:26-slim', `ENV A='$B' C="$D" E=\\$F`, `ARG G=1 H='$I'`].join('\n')

		// Act
		const reading = readDockerfile(text)

		// Assert
		expect(reading).toEqual({
			success: true,
			dockerfile: {
				base: 'node:26-slim',
				steps: [
					{ kind: 'env', variables: { A: "'$B'", C: '"$D"', E: '\\$F' }, line: 2 },
					{ kind: 'arg', name: 'G', defaultValue: '1', line: 3 },
					{ kind: 'arg', name: 'H', defaultValue: "'$I'", line: 3 },
				],
			},
		})
	})

	test('refuses an ENV variable without a value', () => {
		// Arrange
		const text = ['FROM node:26-slim', 'ENV A=1 B'].join('\n')

		// Act
		const reading = readDockerfile(text)

		// Assert
		expect(reading).toEqual({ success: false, problems: ['line 2: ENV gives each variable a value: give B one, such as B=value.'] })
	})

	test('refuses an ENV or ARG without a name, a COPY path with an escape, and lone carriage returns as line ends', () => {
		// Arrange
		const texts = [
			'FROM node:26-slim\nENV A=1 =2',
			'FROM node:26-slim\nARG =1',
			'FROM node:26-slim\nCOPY a\\ b /d/',
			'FROM node:26-slim\rRUN\r',
		]

		// Act
		const readings = texts.map((text) => readDockerfile(text))

		// Assert
		expect(readings).toEqual([
			{ success: false, problems: ['line 2: ENV names each variable it sets, such as NAME=value.'] },
			{ success: false, problems: ['line 2: ARG names each variable, such as NAME=default.'] },
			{ success: false, problems: ['line 2: COPY takes no quotes, escapes or variables: name the paths themselves.'] },
			{ success: false, problems: ['line 2: RUN has no command.'] },
		])
	})

	test('refuses an ENV or ARG value that Docker ends sooner, rather than losing what comes after', () => {
		// Arrange
		const lines = [String.raw`ENV A=it\'s B=2`, String.raw`ENV A='C:\' B=2`, String.raw`ARG A=it\'s B=2`]

		// Act
		const readings = lines.map((line) => readDockerfile(`FROM node:26-slim\n${line}`))

		// Assert
		expect(readings.map((reading) => reading.success)).toEqual([false, false, false])
	})

	test('takes spaces in a value that are quoted or escaped, and in the old ENV form', () => {
		// Arrange
		const text = ['FROM node:26-slim', 'ENV A="b c" D=e\\ f', 'ENV G some text'].join('\n')

		// Act
		const reading = readDockerfile(text)

		// Assert
		expect(reading).toMatchObject({
			success: true,
			dockerfile: { steps: [{ variables: { A: '"b c"', D: 'e\\ f' } }, { variables: { G: 'some text' } }] },
		})
	})

	test('refuses an ARG with several names of which one before the last has no default, as it would be read as a value', () => {
		// Arrange
		const lines = ['ARG A B=1', 'ARG A B', 'ARG A B C']

		// Act
		const readings = lines.map((line) => readDockerfile(`FROM node:26-slim\n${line}`))

		// Assert
		const refused = { success: false, problems: ['line 2: ARG A is followed by another name: give each its own ARG line.'] }
		expect(readings).toEqual([refused, refused, refused])
	})
})
