import { inject } from 'vitest'

declare module 'vitest' {
	export interface ProvidedContext {
		/** The directory that holds every temporary directory of this test run; see `global-setup.mts`. */
		readonly temporaryRoot: string
	}
}

/** The directory this test run's temporary directories go in, which the global setup made. */
export function temporaryRoot(): string {
	const root = inject('temporaryRoot')
	if (typeof root !== 'string') {
		throw new TypeError(
			"No temporary root for this test run: add '@mesh-flow/test-support/global-setup' to `globalSetup` in the package's vitest.config.mts.",
		)
	}
	return root
}
