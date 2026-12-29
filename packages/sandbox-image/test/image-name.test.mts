import { describe, expect, test } from 'vitest'
import { parseImageName } from '../src/image-name.mts'

describe('parseImageName', () => {
	test('reads references as docker pull does', () => {
		// Arrange
		const references = [
			'node:26-slim',
			'node',
			'team/tools:1',
			'docker.io/library/node:26',
			'ghcr.io/team/tools:1',
			'localhost:5000/tools@sha256:abc',
		]

		// Act
		const names = references.map(parseImageName)

		// Assert
		expect(names).toEqual([
			{ registry: 'registry-1.docker.io', repository: 'library/node', reference: '26-slim' },
			{ registry: 'registry-1.docker.io', repository: 'library/node', reference: 'latest' },
			{ registry: 'registry-1.docker.io', repository: 'team/tools', reference: '1' },
			{ registry: 'registry-1.docker.io', repository: 'library/node', reference: '26' },
			{ registry: 'ghcr.io', repository: 'team/tools', reference: '1' },
			{ registry: 'localhost:5000', repository: 'tools', reference: 'sha256:abc' },
		])
	})
})
