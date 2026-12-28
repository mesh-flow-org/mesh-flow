import { fileURLToPath } from 'node:url'
import type { Duration } from '@mesh-flow/duration'
import { defineConfig, mergeConfig, type TestUserConfig, type ViteUserConfig } from 'vitest/config'
import { duration } from '../../../duration/src/_module/duration.mts'

/** The folder that holds the packages: the parent of this package. */
const packagesDirectory = fileURLToPath(new URL('../../../', import.meta.url))

/** The global setup that makes the test run's temporary root. */
const globalSetup = fileURLToPath(new URL('../_module/global-setup.mts', import.meta.url))

/** How long a test, or a hook, may take unless a package says otherwise. */
const defaultTimeout = duration.of('30s')

/** What a package's tests change about {@link testConfig}. */
export interface TestConfigOptions {
	/** How long a test may take. Default: 30 seconds. */
	readonly testTimeout?: Duration
	/** How long a hook may take. Default: the test timeout. */
	readonly hookTimeout?: Duration
	/** More of vitest's test settings, merged over the shared ones. */
	readonly test?: TestUserConfig
}

/**
 * The vitest config every package's tests share: tests in `test/`, the temporary root from the
 * global setup, the timeouts, and every `@mesh-flow/*` import resolved to its sources, so nothing
 * has to be built first. Not through the `source` condition: Pi's packages declare it too, without
 * shipping their sources.
 *
 * @example
 * // vitest.config.mts
 * export default testConfig({
 * 	testTimeout: duration.of('1m'),
 * })
 */
export function testConfig(options: TestConfigOptions = {}): ViteUserConfig {
	const testTimeout = options.testTimeout ?? defaultTimeout
	const hookTimeout = options.hookTimeout ?? testTimeout
	const shared = defineConfig({
		resolve: {
			alias: [
				{ find: /^@mesh-flow\/([\w-]+)$/, replacement: `${packagesDirectory}$1/src/_module/$1.mts` },
				{ find: /^@mesh-flow\/([\w-]+)\/([\w-]+)$/, replacement: `${packagesDirectory}$1/src/_module/$2.mts` },
			],
		},
		test: {
			include: ['test/**/*.{test,spec}.mts'],
			// One directory for the run's temporary directories, removed when the run ends.
			globalSetup: [globalSetup],
			testTimeout: testTimeout.to('ms'),
			hookTimeout: hookTimeout.to('ms'),
		},
	})
	return mergeConfig(shared, defineConfig({ test: options.test ?? {} }))
}
