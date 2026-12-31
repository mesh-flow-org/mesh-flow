import { declaredSite, type HostToolContext } from '@mesh-flow/gateway'
import { atlassianConnector, productNames, type Product } from '../site.mts'
import { credentialNamesOf, type Site } from './site.mts'

/**
 * The site a call names, once it is one the run's app declares, with its credentials from the
 * call's credential store, read on every call so a changed credential counts at once. A Cloud site
 * signs in with its email and API token, a Data Center site with its personal access token. An
 * error says how to set what's missing.
 *
 * @throws When the app doesn't declare the site, and when its credentials aren't set.
 */
export async function readSite(product: Product, { credentials, abortSignal, sites }: HostToolContext, url: string): Promise<Site> {
	const site = declaredSite({ sites }, atlassianConnector, url)
	const names = credentialNamesOf(site)
	const notSet = (missing: readonly string[]) =>
		new Error(
			`There is no ${productNames[product]} sign-in for ${site}. Set ${missing.map((name) => `\`mesh-flow credential set ${name}\``).join(' and ')}.`,
		)
	const token = await credentials.get(names.token, abortSignal)
	if (names.email === undefined) {
		if (token === undefined) throw notSet([names.token])
		return { deployment: 'data-center', url: site, token }
	}
	const email = await credentials.get(names.email, abortSignal)
	if (email === undefined || token === undefined)
		throw notSet(
			[email === undefined ? names.email : undefined, token === undefined ? names.token : undefined].filter((name) => name !== undefined),
		)
	return { deployment: 'cloud', url: site, email, token }
}
