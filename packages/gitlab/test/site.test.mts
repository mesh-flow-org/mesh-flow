import path from 'node:path'
import { keyFile, openCredentialStore, type HostToolContext } from '@mesh-flow/gateway'
import { temporaryDirectory } from '@mesh-flow/test-support'
import { describe, expect, test } from 'vitest'
import { readSite, tokenCredentialOf } from '../src/host/site.mts'

/** The GitLab of the team's own that the tests' app connects to. */
const companySite = 'https://gitlab.example.com'

/** A host call's context whose app connects to {@link companySite}, and whose credential store holds `stored`. */
async function contextWith(stored: Record<string, string>): Promise<HostToolContext> {
	const home = await temporaryDirectory()
	const credentials = openCredentialStore(path.join(home, 'credentials.json'), keyFile(path.join(home, 'store.key')))
	const abortSignal = new AbortController().signal
	for (const [name, value] of Object.entries(stored)) await credentials.set(name, value, abortSignal)
	return { abortSignal, runId: 'run-1', credentials, sites: [{ connector: 'gitlab', url: companySite }], log: () => undefined }
}

describe('readSite', () => {
	test("takes the token of the site the call names, which the app connects to, in one way of writing the site's URL", async () => {
		// Arrange
		const context = await contextWith({ 'gitlab/gitlab.example.com/token': 'glpat-1', 'gitlab/gitlab.com/token': 'glpat-2' })

		// Act
		const site = await readSite(context, 'https://GitLab.example.com/')

		// Assert
		expect(site).toEqual({ url: companySite, token: 'glpat-1' })
	})

	test('reaches gitlab.com without the app declaring it', async () => {
		// Arrange
		const context = await contextWith({ 'gitlab/gitlab.com/token': 'glpat-2' })

		// Act
		const site = await readSite(context, 'https://gitlab.com')

		// Assert
		expect(site).toEqual({ url: 'https://gitlab.com', token: 'glpat-2' })
	})

	test("refuses a site the app doesn't connect to, before any token is read", async () => {
		// Arrange
		const context = await contextWith({ 'gitlab/gitlab.example.com/token': 'glpat-1' })

		// Act
		const read = readSite(context, 'https://gitlab.example.org')

		// Assert
		await expect(read).rejects.toThrow("The app doesn't connect to https://gitlab.example.org with gitlab")
	})

	test("says how to set the site's token when there is none", async () => {
		// Arrange
		const context = await contextWith({ 'gitlab/gitlab.com/token': 'glpat-2' })

		// Act
		const read = readSite(context, companySite)

		// Assert
		await expect(read).rejects.toThrow('mesh-flow credential set gitlab/gitlab.example.com/token')
	})
})

describe('tokenCredentialOf', () => {
	test.for([
		['https://gitlab.example.com', 'gitlab/gitlab.example.com/token'],
		['https://example.com:8443/gitlab', 'gitlab/example.com_8443/gitlab/token'],
	] as const)('names the token of %s after its host and path', ([site, name]) => {
		// Act
		const credential = tokenCredentialOf(site)

		// Assert
		expect(credential).toBe(name)
	})
})
