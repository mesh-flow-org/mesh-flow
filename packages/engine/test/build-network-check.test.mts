import { test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { buildNetworkCheck } from '../src/app/build-network-check.mts'

describe('buildNetworkCheck', () => {
	test('lets a build reach an allowed host on the internet', async ({ abortSignal }) => {
		// Arrange
		const check = buildNetworkCheck([{ kind: 'allow', hosts: ['*.example.org'] }])

		// Act
		const checked = await check({ host: 'mirror.example.org', port: 443, addresses: ['93.184.215.14'] }, abortSignal)

		// Assert
		expect(checked).toEqual({ allowed: true })
	})

	test('refuses a denied host, even where an allow matches it too', async ({ abortSignal }) => {
		// Arrange
		const check = buildNetworkCheck([
			{ kind: 'deny', hosts: ['legacy.example.org'] },
			{ kind: 'allow', hosts: ['*.example.org'] },
		])

		// Act
		const checked = await check({ host: 'legacy.example.org', port: 443, addresses: ['93.184.215.14'] }, abortSignal)

		// Assert
		expect(checked).toEqual({
			allowed: false,
			reason:
				"legacy.example.org isn't allowed by the network of the sandbox's dockerfile: allow('legacy.example.org') lets a build reach it.",
		})
	})

	test('refuses an allowed host whose address is on a local network', async ({ abortSignal }) => {
		// Arrange
		const check = buildNetworkCheck([{ kind: 'allow', hosts: ['intranet.example.org'] }])

		// Act
		const checked = await check({ host: 'intranet.example.org', port: 80, addresses: ['10.1.2.3'] }, abortSignal)

		// Assert
		expect(checked).toEqual({ allowed: false, reason: 'intranet.example.org is 10.1.2.3, on this machine or a local network.' })
	})
})
