import { z } from 'zod'

/** The connector's name, which the sites an app declares go under. */
export const gitlabConnector = 'gitlab'

/** GitLab.com's URL: the site of `gitlab.public`. */
export const gitlabComUrl = 'https://gitlab.com'

/**
 * The GitLab a host tool's call is for, by its URL, such as `https://gitlab.example.com`. The
 * connection fills it in, never an agent; the host checks it is a site the app declares.
 */
export const GitlabSite = z.string().min(1)

/** What a character outside a credential name or a folder name turns into in a site's key. */
const replacement = '_'

/**
 * A site's URL as a name: its host, with `_` for the `:` before a port, and its path, such as
 * `gitlab.example.com` or `example.com_8443/gitlab`. The credential of the site, its clones on the
 * host and its checkouts in the workspace go under it, so two GitLabs never share one.
 */
export function siteKey(site: string): string {
	const { host, pathname } = new URL(site)
	return `${host}${pathname}`.replace(/\/+$/, '').replaceAll(/[^\w./-]/g, replacement)
}
