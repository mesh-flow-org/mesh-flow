import { z } from 'zod'
import { ConnectorName } from './connector-name.mts'

/**
 * A site's URL as an app declares it: https, or http for this machine only, such as a fake in a
 * test, without a user, password, query or fragment, and without a slash at the end, such as
 * `https://gitlab.example.com` or `https://example.com/gitlab`. Two ways of writing one site,
 * such as with a capital in the host or a slash at the end, come out the same, so a credential
 * or a sign-in is kept once per site.
 */
export const SiteUrl = z
	.string()
	.trim()
	.refine((value) => siteUrlProblem(value) === undefined, {
		error: (issue) => siteUrlProblem(String(issue.input)) ?? 'Use the URL of the site.',
	})
	.transform((value) => normalSiteUrl(value))
export type SiteUrl = z.output<typeof SiteUrl>

/** The hosts a site may be reached on over plain http: this machine's own. */
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]'])

/** What is wrong with `value` as the URL of a site, if anything. */
function siteUrlProblem(value: string): string | undefined {
	const parsed = URL.parse(value)
	if (parsed === null || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:'))
		return `${value} isn't an http(s) URL, such as https://code.example.com.`
	// A credential goes to its site's URL: over plain http, anyone on the way could read it.
	if (parsed.protocol === 'http:' && !loopbackHosts.has(parsed.hostname))
		return `${value} is plain http: use https, as a site's credential goes along. Plain http is only for this machine, such as http://127.0.0.1:8080.`
	if (parsed.username !== '' || parsed.password !== '') return 'A site URL has no user or password in it: those are set as credentials.'
	if (parsed.search !== '' || parsed.hash !== '') return `${value} has a query or a fragment: use the address the site starts at.`
	return undefined
}

/** `value`, checked by {@link siteUrlProblem}, in the one way it is kept. */
function normalSiteUrl(value: string): string {
	return new URL(value).href.replace(/\/+$/, '')
}

/**
 * A site a connector reaches, such as one GitLab: its URL, and the OAuth client the user signs in
 * to it with, if they sign in there rather than set a token. A client ID isn't a secret: it names
 * the app the user approves, such as one an admin of the site registered for the team.
 */
export const Site = z.object({
	url: SiteUrl,
	/** The OAuth client to sign in with, such as GitLab's device sign-in. Without it, the site takes a token instead. */
	clientId: z.string().trim().min(1).optional(),
})
export type Site = z.output<typeof Site>

/**
 * A site of a connector that an app's code declares, such as a GitLab of the team's own: the
 * connector reaches only the sites its app declares, and keeps a credential or a session per site.
 */
export const ConnectorSite = Site.extend({
	connector: ConnectorName,
})
export type ConnectorSite = z.output<typeof ConnectorSite>
