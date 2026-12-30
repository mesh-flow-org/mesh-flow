import { z } from 'zod'

/** The connector's name, which the sites an app declares go under. */
export const gitlabConnector = 'gitlab'

/** GitLab.com's URL: the site of `gitlab.public`. */
export const gitlabComUrl = 'https://gitlab.com'

/**
 * The client ID gitlab.com always signs in with: the application ID of mesh-flow's own OAuth
 * application there, of the mesh-flow-org group, public and with the `api` scope.
 */
export const gitlabComClientId = 'd51699d27f0e38939487d9821fd82a953245da64ae156cf73aa952b3fb078de4'

/**
 * The GitLab a host tool's call is for, by its URL, such as `https://gitlab.example.com`. The
 * connection fills it in, never an agent; the host checks it is a site the app declares.
 */
export const GitlabSiteUrl = z.string().min(1)

/** What a character outside a credential name or a folder name turns into in a site's key. */
const replacement = '_'

/**
 * What goes between a site's host and its path in its key: GitLab takes no group named `-`, so a
 * site at a path never shares a key with a project of the site at the host, such as
 * `example.com/gitlab` with project `api` and `example.com` with project `gitlab/api`.
 */
const pathMarker = '-'

/**
 * A site's URL as a name: its host, with `_` for the `:` before a port, and its path after a `-`,
 * such as `gitlab.example.com` or `example.com_8443/-/gitlab`. The credential of the site, its
 * clones on the host and its checkouts in the workspace go under it, so two GitLabs never share one.
 */
export function siteKey(site: string): string {
	const { host, pathname } = new URL(site)
	const sitePath = pathname.replace(/\/+$/, '')
	return (sitePath === '' ? host : `${host}/${pathMarker}${sitePath}`).replaceAll(/[^\w./-]/g, replacement)
}
