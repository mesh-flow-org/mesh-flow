/**
 * The host half of the GitLab connector: the tools that run on the host with each GitLab's
 * session or token, and the device sign-in, which the engine loads with
 * `mesh-flow connector add @mesh-flow/gitlab`.
 *
 * @module
 */
export { defaultFetchRetry, type FetchRetryOptions } from '@mesh-flow/gateway'
export { connector, gitlabConnectorHost, gitlabHostTools, type GitlabConnectorOptions, type GitlabHostOptions } from '../host/connector.mts'
export { sessionCredentialOf } from '../host/oauth-session.mts'
export { gitlabComClientId } from '../host/client-id.mts'
export { tokenCredentialOf } from '../host/site-access.mts'
