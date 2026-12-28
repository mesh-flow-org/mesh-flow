import { testConfig } from '@mesh-flow/test-support/vitest-config'
import { duration } from '../duration/src/_module/duration.mts'

export default testConfig({
	// Each test pushes and opens merge requests through a gateway with real git, which takes over
	// 30 seconds for the longest ones on a busy Windows runner, where every git process is slow to start.
	testTimeout: duration.of('1m'),
	hookTimeout: duration.of('30s'),
})
