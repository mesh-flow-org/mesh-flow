import { testConfig } from '@mesh-flow/test-support/vitest-config'
import { stepTimeout } from './test/support/step-timeout.mts'

export default testConfig({
	test: {
		// As long as a browser test's steps may take, so a poll on a busy runner doesn't give up first.
		expect: {
			poll: {
				timeout: stepTimeout.to('ms'),
			},
		},
	},
})
