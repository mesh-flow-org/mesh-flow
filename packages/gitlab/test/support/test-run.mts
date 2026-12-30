import { testGateway } from '@mesh-flow/connector-test-support'
import type { Gateway, HostTool } from '@mesh-flow/gateway'
import { tokenCredentialOf } from '../../src/host/site-access.mts'

/** The GitLab token the test's credential store holds. */
export const testToken = 'glpat-test'

/** A gateway in a fresh directory with `tools`, and the token of the GitLab at `siteUrl` set. */
export function gitlabGateway(tools: readonly HostTool[], siteUrl: string): Promise<Gateway> {
	return testGateway(tools, { [tokenCredentialOf(siteUrl)]: testToken })
}
