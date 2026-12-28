import { testGateway } from '@mesh-flow/connector-test-support'
import type { Gateway, HostTool } from '@mesh-flow/gateway'
import { tokenCredential } from '../../src/host/api.mts'

/** The GitHub token the test's credential store holds. */
export const testToken = 'ghp_test'

/** A gateway in a fresh directory with `tools` and the GitHub token set. */
export function githubGateway(tools: readonly HostTool[]): Promise<Gateway> {
	return testGateway(tools, { [tokenCredential]: testToken })
}
