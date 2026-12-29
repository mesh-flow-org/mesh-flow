import { describe, expect, test } from 'vitest'
import { parseAuthority } from '../src/proxy-authority.mts'

describe('parseAuthority', () => {
	test('reads a host or an address and its port, port 80 too', () => {
		// Arrange
		const authorities = ['deb.debian.org:443', 'Deb.Debian.org:80', '93.184.215.14:80', '[2001:db8::1]:80']

		// Act
		const parsed = authorities.map(parseAuthority)

		// Assert
		expect(parsed).toEqual([
			{ host: 'deb.debian.org', port: 443 },
			{ host: 'deb.debian.org', port: 80 },
			{ host: '93.184.215.14', port: 80 },
			{ host: '2001:db8::1', port: 80 },
		])
	})

	test('refuses what is not a host and a port', () => {
		// Arrange
		const authorities = ['deb.debian.org', 'deb.debian.org:0', 'deb.debian.org:65536', 'user@host:80', '[not-ipv6]:80', 'host:80/path', '']

		// Act
		const parsed = authorities.map(parseAuthority)

		// Assert
		expect(parsed).toEqual(authorities.map(() => undefined))
	})
})
