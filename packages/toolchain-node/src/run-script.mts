import { packageJsonOf } from './package-json.mts'
import { pnpm, usesPnpm, type Command } from './package-manager.mts'
import { runCommand } from './run-command.mts'

/** What a script came to: whether it succeeded, and the end of what it wrote. */
export interface ScriptResult {
	readonly succeeded: boolean
	/** The end of the output, both streams as they came: where a test runner or linter sums up. */
	readonly output: string
}

/** What `runPackageScript` takes. */
export interface RunScriptOptions {
	/** The directory of the `package.json`, as an absolute path. */
	readonly directory: string
	/** The name of the script in `package.json`, such as `test`. */
	readonly script: string
	/** Arguments for the script, such as a test file to run alone. */
	readonly scriptArguments?: readonly string[] | undefined
	readonly abortSignal: AbortSignal
}

/** How many lines of the end of the output a result keeps. */
const tailLineCount = 100

/**
 * `CI=true`, which test runners such as vitest and jest read to run once rather than watch: a
 * watcher never exits. Linters and other tools leave their interactive output out for it too.
 */
const nonInteractive = { CI: 'true' }

/**
 * Runs a script of a project's `package.json` with the project's package manager: pnpm for a
 * pnpm lockfile, npm otherwise. A script the project doesn't have fails without running anything,
 * and says which scripts it does have.
 */
export async function runPackageScript({ directory, script, scriptArguments = [], abortSignal }: RunScriptOptions): Promise<ScriptResult> {
	const packageJson = await packageJsonOf(directory)
	if (packageJson === undefined) return { succeeded: false, output: `${directory} has no package.json, so it has no scripts.` }
	const scripts = Object.keys(packageJson.scripts ?? {})
	if (!scripts.includes(script)) {
		const present = scripts.length === 0 ? 'none' : scripts.join(', ')
		return { succeeded: false, output: `The package.json in ${directory} has no "${script}" script. Its scripts: ${present}.` }
	}
	const command: Command = (await usesPnpm(directory))
		? pnpm(packageJson, 'run', script, ...scriptArguments)
		: ['npm', 'run', script, ...(scriptArguments.length === 0 ? [] : ['--', ...scriptArguments])]
	const result = await runCommand(command, { workingDirectory: directory, environment: nonInteractive, abortSignal })
	abortSignal.throwIfAborted()
	return { succeeded: result.succeeded, output: result.output.split(/\r?\n/).slice(-tailLineCount).join('\n') }
}
