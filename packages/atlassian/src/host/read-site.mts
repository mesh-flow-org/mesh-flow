import { declaredSite, type HostToolContext } from '@mesh-flow/gateway'
import { atlassianConnector, isCloud, productNames, type Product } from '../atlassian-site.mts'
import { cloudCredentialNames, type Site } from './site.mts'

/**
 * The site a call names, once it is an Atlassian Cloud site the run's app declares, with the
 * Atlassian account's email and API token from the call's credential store, read on every call so
 * a changed credential counts at once. An error says how to set what's missing.
 *
 * @throws When the app doesn't declare the site, when it isn't a Cloud site, and when the
 * account's credentials aren't set.
 */
export async function readSite(product: Product, { credentials, abortSignal, sites }: HostToolContext, url: string): Promise<Site> {
	const site = declaredSite({ sites }, atlassianConnector, url)
	// The account's token only goes to Atlassian's own hosts.
	if (!isCloud(site)) throw new Error(`${site} isn't an Atlassian Cloud site, so the Atlassian account doesn't sign in to it.`)
	const { email: emailName, token: tokenName } = cloudCredentialNames
	const [email, token] = await Promise.all([credentials.get(emailName, abortSignal), credentials.get(tokenName, abortSignal)])
	if (email === undefined || token === undefined) {
		const missing = [email === undefined ? emailName : undefined, token === undefined ? tokenName : undefined]
			.filter((name) => name !== undefined)
			.map((name) => `\`mesh-flow credential set ${name}\``)
		throw new Error(`There is no ${productNames[product]} sign-in for ${site}. Set ${missing.join(' and ')}.`)
	}
	return { url: site, email, token }
}
