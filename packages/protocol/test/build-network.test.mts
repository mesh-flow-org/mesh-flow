import { describe, expect, test } from 'vitest'
import { buildNetworkDecision } from '../src/build-network.mts'

describe('buildNetworkDecision', () => {
	test('allows what an allow matches and no deny does, whatever the order, and says why not', () => {
		// Arrange
		const rules = [
			{ kind: 'deny', hosts: ['legacy.example.org'] },
			{ kind: 'allow', hosts: ['*.example.org'] },
		] as const
		const hosts = ['New.example.org.', 'legacy.example.org', 'example.com', '93.184.215.14']

		// Act
		const decisions = hosts.map((host) => buildNetworkDecision(rules, host))

		// Assert
		expect(decisions).toEqual([
			{ allowed: true },
			{ allowed: false, because: 'denied' },
			{ allowed: false, because: 'not-allowed' },
			{ allowed: false, because: 'no-host-name' },
		])
	})
})
