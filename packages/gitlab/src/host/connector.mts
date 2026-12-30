import { connectorHost, missingCredentials, type ConnectorHost, type HostTool } from '@mesh-flow/gateway'
import { gitlabComUrl, gitlabConnector } from '../site.mts'
import { gitlabApi, type GitlabApiOptions } from './api.mts'
import { deviceSignIn } from './device-sign-in.mts'
import { gitHostTools } from './git-host-tools.mts'
import { gitRemotes, type GitRemoteOptions } from './git-remote.mts'
import { mergeRequestHostTools } from './merge-request-tools.mts'
import { pipelineHostTools } from './pipeline-tools.mts'
import { searchHostTools } from './search-tools.mts'
import { readOauthSession } from './oauth-session.mts'
import { publicClientIdOf } from './client-id.mts'
import { siteAccess, tokenCredentialOf } from './site-access.mts'

/**
 * What the GitLab host tools run on: `credentials` keeps a renewed sign-in session, and
 * `gitlabComClientId` is the client ID gitlab.com signs in with when the app doesn't declare one.
 */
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
	const readSiteAccess = siteAccess(options)
	const api = gitlabApi(options, readSiteAccess)
	return [
		...searchHostTools(api),
		...mergeRequestHostTools(api),
		...pipelineHostTools(api),
		...gitHostTools(gitRemotes(options, readSiteAccess)),
	]
}

/** What {@link gitlabConnectorHost} works with, for a test against a fake GitLab. */
export interface GitlabConnectorOptions extends GitlabApiOptions, Pick<GitlabHostOptions, 'remoteUrl' | 'gitlabComClientId'> {
	/** The time now, for a session's end. Default: the clock. */
	readonly now?: () => Date
}

/**
 * The GitLab connector's host half: {@link gitlabHostTools} on the connector's own directory and
 * credentials, the device sign-in to each GitLab the app connects to with a client ID, and whether
 * its session holds. A GitLab without a client ID takes a token instead, which the settings check
 * asks for. The engine loads {@link connector}.
 *
 * @param options - For a test against a fake GitLab: `fetch` and `remoteUrl` point at fakes, `now`
 * sets the clock, `gitlabComClientId` the client ID gitlab.com signs in with.
 * @returns The connector's host half, for the engine or a gateway of your own.
 *
 * @example A test against a fake GitLab
 * ```ts
 * import { gitlabConnectorHost } from '@mesh-flow/gitlab/host'
 *
 * const fixedNow = new Date('2026-12-30T12:00:00.000Z')
 * const host = gitlabConnectorHost({
 * 	fetch: fakeGitlab,
 * 	now: () => fixedNow,
 * })
 * ```
 */
export function gitlabConnectorHost(options: GitlabConnectorOptions = {}): ConnectorHost {
	const publicClientId = publicClientIdOf(options)
	const now = options.now ?? (() => new Date())
	const publicSite = { url: gitlabComUrl, ...(publicClientId === undefined ? {} : { clientId: publicClientId }) }
	return connectorHost(
		gitlabConnector,
		({ directory, credentials }) => gitlabHostTools({ ...options, directory, credentials, gitlabComClientId: publicClientId }),
		{
			sites: [publicSite],
			signIn: (context) => deviceSignIn(context, options),
			session: async ({ credentials }, abortSignal, site) => {
				const session = site === undefined ? undefined : await readOauthSession(credentials, site, abortSignal)
				if (session === undefined) return { status: 'sign-in-needed' }
				// A refresh token renews the session without the user, for as long as GitLab keeps it.
				if (session.refreshToken !== undefined) return { status: 'signed-in' }
				if (session.expiresAt === undefined) return { status: 'signed-in' }
				const expiresAt = new Date(session.expiresAt)
				return expiresAt > now() ? { status: 'signed-in', expiresAt } : { status: 'sign-in-needed' }
			},
			// A token per site the app connects to without a client ID: one with a client ID signs in.
			// `gitlab.public` declares no site, so an app that connects to no GitLab of its own is asked
			// for gitlab.com's token, unless gitlab.com signs in.
			missingSettings: ({ credentials, sites }, abortSignal) =>
				missingCredentials(
					credentials,
					(sites.length === 0 ? [publicSite] : sites)
						.filter((site) => site.clientId === undefined)
						.map((site) => ({ name: tokenCredentialOf(site.url) })),
					abortSignal,
				),
		},
	)
}

/**
 * The GitLab connector's host half, as `mesh-flow connector add @mesh-flow/gitlab` loads it:
 * {@link gitlabConnectorHost} with the defaults. A GitLab the app connects to with a client ID
 * signs in: `mesh-flow login gitlab <site>`, or a run that needs it waits for the sign-in. Set the
 * token of each other GitLab with `mesh-flow credential set`; `mesh-flow deploy` and the UI's
 * settings name the ones still missing.
 *
 * @example
 * ```sh
 * mesh-flow connector add @mesh-flow/gitlab
 * mesh-flow login gitlab https://gitlab.example.com
 * mesh-flow credential set gitlab/gitlab.other.example/token < token.txt
 * ```
 */
export const connector: ConnectorHost = gitlabConnectorHost()
