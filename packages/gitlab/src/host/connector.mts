import { connectorHost, missingCredentials, type ConnectorHost, type HostTool } from '@mesh-flow/gateway'
import { gitlabComUrl } from '../site.mts'
import { gitlabApi, type GitlabApiOptions } from './api.mts'
import { gitHostTools } from './git-host-tools.mts'
import { gitRemotes, type GitRemoteOptions } from './git-remote.mts'
import { mergeRequestHostTools } from './merge-request-tools.mts'
import { pipelineHostTools } from './pipeline-tools.mts'
import { searchHostTools } from './search-tools.mts'
import { tokenCredentialOf } from './site.mts'

/** What the GitLab host tools run on. */
export interface GitlabHostOptions extends GitlabApiOptions, GitRemoteOptions {}

/**
 * The host halves of every GitLab tool: the API calls and the git fetches and pushes, each on the
 * GitLab its call names, which has to be a site the run's app declares with `gitlab.connect` or
 * `gitlab.public`, with that site's own token from the credential store, such as
 * `gitlab/gitlab.example.com/token`. The engine loads them itself with
 * `mesh-flow connector add @mesh-flow/gitlab`; call this when you embed a gateway of your own, or
 * to test a workflow against a fake GitLab.
 *
 * @param options - `directory`: where the host keeps its clones, one folder per site. For a test,
 * `fetch` and `remoteUrl` point the tools at fakes of your own; `retry` sets how a read GitLab
 * didn't answer is sent again.
 * @returns The host tools, for the gateway.
 *
 * @example A test against a fake GitLab
 * ```ts
 * import { defaultFetchRetry, gitlabHostTools } from '@mesh-flow/gitlab/host'
 *
 * const tools = gitlabHostTools({
 * 	directory: '/tmp/gitlab-host',
 * 	fetch: (input, init) => fetch(String(input).replace('https://gitlab.example.com', 'http://127.0.0.1:4010'), init),
 * 	remoteUrl: (_site, project) => `file:///tmp/remotes/${project}.git`,
 * 	retry: { ...defaultFetchRetry, waits: [] },
 * })
 * ```
 */
export function gitlabHostTools(options: GitlabHostOptions): HostTool[] {
	const api = gitlabApi(options)
	return [...searchHostTools(api), ...mergeRequestHostTools(api), ...pipelineHostTools(api), ...gitHostTools(gitRemotes(options))]
}

/**
 * The GitLab connector's host half, as `mesh-flow connector add @mesh-flow/gitlab` loads it:
 * {@link gitlabHostTools} with the defaults. Set the token of each GitLab the app connects to with
 * `mesh-flow credential set`; `mesh-flow deploy` and the UI's settings name the ones still missing.
 *
 * @example
 * ```sh
 * mesh-flow connector add @mesh-flow/gitlab
 * mesh-flow credential set gitlab/gitlab.example.com/token < token.txt
 * ```
 */
export const connector: ConnectorHost = connectorHost('gitlab', ({ directory }) => gitlabHostTools({ directory }), {
	// A token per site the app connects to. An app that uses GitLab and connects to no site of its
	// own uses `gitlab.public`, which doesn't declare gitlab.com, so every app with the package isn't asked for it.
	missingSettings: ({ credentials, sites }, abortSignal) =>
		missingCredentials(
			credentials,
			(sites.length === 0 ? [gitlabComUrl] : sites).map((site) => ({ name: tokenCredentialOf(site) })),
			abortSignal,
		),
})
