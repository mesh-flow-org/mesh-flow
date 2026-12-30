import type { HostToolContext } from '@mesh-flow/gateway'
import { gitlabComClientId, gitlabComUrl, gitlabConnector } from '../site.mts'

/** The client ID `site` signs in with: gitlab.com's own, or the one the app declares the site with. */
export function clientIdOf(context: Pick<HostToolContext, 'sites'>, site: string): string | undefined {
	if (site === gitlabComUrl) return gitlabComClientId
	return context.sites.find((listed) => listed.connector === gitlabConnector && listed.url === site)?.clientId
}
