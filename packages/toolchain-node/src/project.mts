import path from 'node:path'
import type { NodeCheckout } from './node-checkout.mts'

/** Where in a checkout its `package.json` is, for what takes a checkout. */
export interface NodeProjectOptions {
	/**
	 * The directory of the `package.json` to work on, relative to the checkout, such as `app` for a
	 * checkout that keeps its Node.js project in `app/`. Default: the checkout itself.
	 */
	readonly project?: string | undefined
}

/** The directory of the project `options` name in a checkout, as an absolute path: the checkout itself by default. */
export function projectOf(checkout: NodeCheckout, options: NodeProjectOptions): string {
	return options.project === undefined ? checkout.directory : path.resolve(checkout.directory, options.project)
}
