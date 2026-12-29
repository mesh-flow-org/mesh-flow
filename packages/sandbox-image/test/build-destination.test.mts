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
			'::ffff:7f00:1',
			'0.0.0.0',
			'64:ff9b::a9fe:a9fe',
			'2002:7f00:1::',
			'198.18.0.1',
			'::7f00:1',
			'::127.0.0.1',
			'::ffff:0:7f00:1',
			'64:ff9b:1::a9fe:a9fe',
			'fec0::1',
			'2001::1',
			'192.88.99.1',
			'not an address',
		]

		// Act
		const notLocal = local.filter((address) => !isLocalAddress(address))

		// Assert
		expect(notLocal).toEqual([])
	})

	test('takes addresses on the internet as not local', () => {
		// Arrange
		const internet = ['1.1.1.1', '151.101.2.132', '2a04:4e42::644', '::ffff:1.1.1.1']

		// Act
		const local = internet.filter(isLocalAddress)

		// Assert
		expect(local).toEqual([])
	})
})

describe('internetOnly', () => {
	test('refuses a host that resolves to a local address, and says which', async ({ abortSignal }) => {
		// Arrange
		const destination = { host: 'registry.example', port: 443, addresses: ['1.1.1.1', '127.0.0.1'] }

		// Act
		const checked = await internetOnly(destination, abortSignal)

		// Assert
		expect(checked).toEqual({ allowed: false, reason: "registry.example is 127.0.0.1, on the engine's machine or a local network." })
	})

	test('lets a host on the internet through', async ({ abortSignal }) => {
		// Arrange
		const destination = { host: 'deb.debian.org', port: 80, addresses: ['151.101.2.132'] }

		// Act
		const checked = await internetOnly(destination, abortSignal)

		// Assert
		expect(checked).toEqual({ allowed: true })
	})
})
