import { test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { internetOnly, isLocalAddress } from '../src/build-destination.mts'

describe('isLocalAddress', () => {
	test('takes loopback, private, link-local and shared addresses as local, also IPv4 written as IPv6', () => {
		// Arrange
		const local = [
			'127.0.0.1',
			'10.1.2.3',
			'172.20.0.1',
			'192.168.1.1',
			'169.254.169.254',
			'100.64.0.1',
			'::1',
			'fd00::1',
			'fe80::1',
			'::ffff:127.0.0.1',
			'0.0.0.0',
		]

		// Act
		const notLocal = local.filter((address) => !isLocalAddress(address))

		// Assert
		expect(notLocal).toEqual([])
	})

	test('takes addresses on the internet as not local', () => {
		// Act
		const local = ['1.1.1.1', '151.101.2.132', '2a04:4e42::644', '::ffff:1.1.1.1'].filter(isLocalAddress)

		// Assert
		expect(local).toEqual([])
	})
})

describe('internetOnly', () => {
	test('refuses a host that resolves to a local address, and says which', async ({ abortSignal }) => {
		// Act
		const checked = await internetOnly({ host: 'registry.example', port: 443, addresses: ['1.1.1.1', '127.0.0.1'] }, abortSignal)

		// Assert
		expect(checked).toEqual({ allowed: false, reason: 'registry.example is 127.0.0.1, on this machine or a local network.' })
	})

	test('lets a host on the internet through', async ({ abortSignal }) => {
		// Act
		const checked = await internetOnly({ host: 'deb.debian.org', port: 80, addresses: ['151.101.2.132'] }, abortSignal)

		// Assert
		expect(checked).toEqual({ allowed: true })
	})
})
