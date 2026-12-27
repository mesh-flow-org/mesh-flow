import { testGateway } from '@mesh-flow/connector-test-support'
import type { Gateway, HostTool } from '@mesh-flow/gateway'
import { tokenCredential, urlCredential } from '../../src/host/site.mts'

/** The GitLab token the test's credential store holds. */
export const testToken = 'glpat-test'

/** A gateway in a fresh directory with `tools`, and the GitLab token and URL set. */
export function gitlabGateway(tools: readonly HostTool[], siteUrl: string): Promise<Gateway> {
	return testGateway(tools, { [tokenCredential]: testToken, [urlCredential]: siteUrl })
}
