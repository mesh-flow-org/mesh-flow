import { tool } from '@mesh-flow/core'
import { z } from 'zod'
import { Directory } from './directory.mts'
import { runPackageScript } from './run-script.mts'

/**
 * The tool that runs a script of the `package.json` in a directory, such as `test`, `lint` or
 * `typecheck`, with the project's package manager: pnpm for a pnpm lockfile, npm otherwise. For an
 * agent to check its work while it works, without having to find the package manager itself.
 *
 * A tool for agents and a function for code. Runs in the sandbox, with `CI=true`, so a test runner
 * runs once rather than watching. A script the project doesn't have fails, and the result names
 * the scripts it does have.
 *
 * Input: `{ directory, script, arguments? }`. `directory` is the absolute path of the directory
 * the `package.json` is in; `arguments` go to the script, such as a test file to run alone. The
 * result says whether the script succeeded, and holds the end of its output.
 *
 * @throws When `directory` isn't an absolute path, and, with the stop's reason, when the run stops.
 *
 * @example From code
 * ```ts
 * const result = await node.runScript({
 * 	directory: repository.directory,
 * 	script: 'lint',
 * })
 * if (!result.succeeded) await github.comment(issue, `Lint fails on main:\n${result.output}`)
 * ```
 *
 * @example For an agent
 * ```ts
 * await developer.loop`Fix ${issue} in ${repository}. Run its tests with ${node.runScript} until they pass.`
 * ```
 */
export const runScript = tool('nodeRunScript', {
	description: 'Runs a script of the package.json in a directory, such as test or lint, with its package manager',
	input: z.object({
		directory: Directory,
		script: z.string().min(1).describe('The name of the script in package.json, such as test'),
		arguments: z.array(z.string()).optional().describe('Arguments for the script, such as a test file to run alone'),
	}),
	action: ({ directory, script, arguments: scriptArguments }, { abortSignal }) =>
		runPackageScript({ directory, script, scriptArguments, abortSignal }),
	describe: ({ script }, { succeeded }) => `${script}: ${succeeded ? 'passed' : 'failed'}`,
})
