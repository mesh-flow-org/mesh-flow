import { testConfig } from '@mesh-flow/test-support/vitest-config'
import { duration } from '../duration/src/_module/duration.mts'

export default testConfig({
	// The functional tests run git against a local remote many times, which takes up to half a
	// minute on a Windows runner, so they get as long as GitLab's do.
	testTimeout: duration.of('1m'),
})
