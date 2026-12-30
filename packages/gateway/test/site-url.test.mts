import { describe, expect, test } from 'vitest'
import { siteUrl } from '../src/credentials/site-url.mts'

describe('siteUrl', () => {
	test('takes an http(s) URL without the spaces around it or the slash at its end', () => {
		// Act
		const urls = [
			siteUrl(' https://forge.example.com/ \n', 'forge/url', 'https://forge.example.com'),
			siteUrl('http://jira.local', 'jira/url', 'https://jira.example.com'),
		]

		// Assert
		expect(urls).toEqual(['https://forge.example.com', 'http://jira.local'])
	})

	test('refuses what is no http(s) URL, naming the credential', () => {
		// Arrange
		const withoutScheme = 'forge.example.com'

		// Act
		const read = () => siteUrl(withoutScheme, 'forge/url', 'https://forge.example.com')

		// Assert
		expect(read).toThrow("forge/url isn't an http(s) URL. Set it to where the site is, such as https://forge.example.com.")
	})
})
