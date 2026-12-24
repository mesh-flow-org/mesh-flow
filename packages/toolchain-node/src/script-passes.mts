import { check, type Check } from '@mesh-flow/core'
import type { NodeCheckout } from './node-checkout.mts'
import { projectOf, type NodeProjectOptions } from './project.mts'
import { runPackageScript } from './run-script.mts'

/**
 * A check for `verify`: runs a script of the checkout's `package.json`, such as `test`, `lint` or
 * `typecheck`, with the project's package manager, and reports a failed run as a finding with the
 * end of its output. A script the project doesn't have is a finding too, rather than a pass.
 *
 * @param repository - The checkout: anything with a `directory`, such as a connector's checkout.
 * @param script - The name of the script in `package.json`.
 * @param options - `project`: the directory of the `package.json`, relative to the checkout, when
 * it isn't at its root.
 * @returns The check, for `verify` in an agent's template, or for `runCheck` in code. No findings
 * means the script passed.
 * @throws From the check, with the stop's reason, when the run stops.
 *
 * @example From code
 * ```ts
 * const findings = await runCheck(node.scriptPasses(repository, 'test'), { abortSignal })
 * if (findings.length > 0) throw new Error(`The tests of ${repository.name} fail on main.`)
 * ```
 *
 * @example For an agent
 * ```ts
 * await developer.loop`
 * 	Fix ${issue} in ${repository}, then hand in with ${verify(
 * 		node.scriptPasses(repository, 'lint'),
 * 		node.scriptPasses(repository, 'test'),
 * 	)}.
 * `
 * ```
 */
export function scriptPasses(repository: NodeCheckout, script: string, options: NodeProjectOptions = {}): Check {
	const directory = projectOf(repository, options)
	return check(script, async ({ abortSignal }) => {
		const result = await runPackageScript({ directory, script, abortSignal })
		return result.succeeded ? [] : [{ source: script, message: result.output }]
	})
}
