import path from 'node:path'
import { gitRemote as sharedGitRemote, type GitRemote } from '@mesh-flow/code-repository/host'
import type { HostToolContext } from '@mesh-flow/gateway'
import { basicAuthHeaderEnvironment } from '@mesh-flow/git'
import { siteKey } from '../site.mts'
import { signInAgainError } from './sign-in-again-error.mts'
import { declaredGitlabSite, siteAccess, type ReadSiteAccess } from './site.mts'

/** Where the host clones live and how it reaches GitLab over git. */
export interface GitRemoteOptions {
	/** The connector's own directory: one bare clone per project goes in it, under its site and its groups. */
	readonly directory: string
	/** The URL to clone a project of a site from. Default: the project on the site over HTTPS. */
	readonly remoteUrl?: (site: string, project: string, context: HostToolContext) => string | Promise<string>
}

/** The clones of each GitLab's projects on the host, fetched and pushed with that GitLab's token. */
export type GitRemotes = (site: string, context: HostToolContext) => GitRemote

/**
 * Clones of GitLab projects on the host, one set per site under `options.directory`, so two GitLabs
 * with a project of the same path never share a clone. Each site's are fetched and pushed with the
 * token of that site, or the session of its sign-in, and only for a site the run's app declares, or
 * gitlab.com. A session GitLab no longer takes makes the run wait for a sign-in, as an API call does.
 */
export function gitRemotes(options: GitRemoteOptions, readSiteAccess: ReadSiteAccess = siteAccess()): GitRemotes {
	const remotes = new Map<string, GitRemote>()
	return (url, context) => {
		const site = declaredGitlabSite(context, url)
		// By key, as the clones' folder is: one folder, one remote, one call at a time.
		const key = siteKey(site)
		const known = remotes.get(key)
		if (known !== undefined) return known
		const remote = sharedGitRemote({
			directory: path.join(options.directory, ...key.split('/')),
			remoteUrl: (project, callContext) => options.remoteUrl?.(site, project, callContext) ?? `${site}/${project}.git`,
			// The path's segments were checked by `ProjectPath`: none is `.` or `..`. GitLab ignores case in
			// paths, so `Team/Api` and `team/api` share one clone, and one call at a time.
			cloneSegments: (project) => project.toLowerCase().split('/'),
			// GitLab takes a token as the password of any user name; `oauth2` is the one its docs use.
			credentialEnvironment: async (callContext) => basicAuthHeaderEnvironment('oauth2', (await readSiteAccess(callContext, site)).token),
			// A session GitLab ended before its time, such as one the user revoked: only a new sign-in helps.
			loginRefusedError: async (callContext) =>
				(await readSiteAccess(callContext, site)).signedIn ? signInAgainError(site, 'GitLab no longer takes the session') : undefined,
			codeHostName: `GitLab at ${site}`,
		})
		remotes.set(key, remote)
		return remote
	}
}
