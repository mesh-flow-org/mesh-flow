import { configDefaults } from 'vitest/config'
import { testConfig } from '@mesh-flow/test-support/vitest-config'
import { duration } from '../duration/src/_module/duration.mts'

export default testConfig({
	// The conformance suite starts real sandboxes; a pause writes all memory to disk first.
	testTimeout: duration.of('2m'),
	test: {
		// gVisor is Linux only, and its unit tests run POSIX shell scripts.
		exclude: [...configDefaults.exclude, ...(process.platform === 'win32' ? ['test/gvisor/**', 'test/conformance/gvisor.spec.mts'] : [])],
	},
})
