import { describe, expect, test } from 'vitest'
import { allowDebian } from '../src/app/allow-debian.mts'
import { allow, deny } from '../src/app/build-network.mts'
import { defaultBuildNetwork } from '../src/app/default-build-network.mts'
import { dockerfile } from '../src/app/dockerfile.mts'

describe('dockerfile', () => {
	test("takes the Dockerfile's folder as its build context, with the default resources", () => {
		// Arrange
		const options = { path: './sandbox/Dockerfile' }

		// Act
		const sandbox = dockerfile(options)

		// Assert
		expect(sandbox).toEqual({
			dockerfile: { path: 'sandbox/Dockerfile', context: 'sandbox' },
			cpus: 2,
			memoryMb: 2048,
			registries: [],
			network: [
				{ kind: 'allow', hosts: ['deb.debian.org', 'security.debian.org'] },
				{ kind: 'allow', hosts: ['archive.ubuntu.com', 'security.ubuntu.com', 'ports.ubuntu.com'] },
				{ kind: 'allow', hosts: ['dl-cdn.alpinelinux.org'] },
			],
		})
	})

	test('takes a context, resources and an empty network of its own', () => {
		// Arrange
		const options = { path: './sandbox/../sandbox/Dockerfile', cpus: 4, memoryMb: 4096, build: { context: './', network: [] } }

		// Act
		const sandbox = dockerfile(options)

		// Assert
		expect(sandbox).toEqual({
			dockerfile: { path: 'sandbox/Dockerfile', context: '.' },
			cpus: 4,
			memoryMb: 4096,
			registries: [],
			network: [],
		})
	})

	test('keeps the default of the build option it is not given', () => {
		// Arrange
		const builds = [{}, { context: './' }, { network: [] }]

		// Act
		const sandboxes = builds.map((build) => dockerfile({ path: './sandbox/Dockerfile', build }))

		// Assert
		expect(sandboxes.map(({ dockerfile: { context }, network }) => ({ context, network }))).toEqual([
			{ context: 'sandbox', network: defaultBuildNetwork },
			{ context: '.', network: defaultBuildNetwork },
			{ context: 'sandbox', network: [] },
		])
	})

	test('names the build option it refuses', () => {
		// Arrange
		const build = { context: 'sandbox' }

		// Act
		const making = () => dockerfile({ path: './Dockerfile', build })

		// Assert
		expect(making).toThrow("dockerfile's build.context starts with ./, as a path relative to the app's folder: sandbox")
	})

	test("refuses paths outside the app's folder", () => {
		// Arrange
		const outside = [{ path: './../Dockerfile' }, { path: './Dockerfile', build: { context: './sandbox/../..' } }]

		// Act
		const refusals = outside.map((options) => () => dockerfile(options))

		// Assert
		for (const refusal of refusals) expect(refusal).toThrow(/has to be in the app's folder/)
	})

	test("refuses a path that doesn't start with ./, also an absolute, home or Windows one", () => {
		// Arrange
		const unmarked = [
			{ path: 'Dockerfile' },
			{ path: '' },
			{ path: '/srv/Dockerfile' },
			{ path: '~/Dockerfile' },
			{ path: '../Dockerfile' },
			{ path: 'C:\\app\\Dockerfile' },
			{ path: './Dockerfile', build: { context: 'sandbox' } },
		]

		// Act
		const refusals = unmarked.map((options) => () => dockerfile(options))

		// Assert
		for (const refusal of refusals) expect(refusal).toThrow(/starts with \.\/, as a path relative to the app's folder/)
	})

	test('refuses a backslash between folders, also on Windows', () => {
		// Arrange
		const options = { path: './sandbox\\Dockerfile' }

		// Act
		const making = () => dockerfile(options)

		// Assert
		expect(making).toThrow("dockerfile's path has / between folders, also on Windows: ./sandbox\\Dockerfile")
	})

	test('refuses a network rule written by hand whose host is no host pattern', () => {
		// Arrange
		const network = [{ kind: 'allow', hosts: ['Deb.debian.org'] }] as const

		// Act
		const defining = () => dockerfile({ path: './Dockerfile', build: { network } })

		// Assert
		expect(defining).toThrow('allow: "Deb.debian.org" is in upper case: write it as deb.debian.org.')
	})

	test('takes the network rules it is given, in their order', () => {
		// Arrange
		const network = [allowDebian, allow('*.example.org', 'mirror.example.com'), deny('legacy.example.org')]

		// Act
		const sandbox = dockerfile({ path: './Dockerfile', build: { network } })

		// Assert
		expect(sandbox.network).toEqual([
			{ kind: 'allow', hosts: ['deb.debian.org', 'security.debian.org'] },
			{ kind: 'allow', hosts: ['*.example.org', 'mirror.example.com'] },
			{ kind: 'deny', hosts: ['legacy.example.org'] },
		])
	})
})

describe('allow and deny', () => {
	test('refuse what is not a host pattern', () => {
		// Arrange
		const patterns = ['Example.org', 'https://example.org', '*.org', 'exa mple.org', '10.0.0.1', '10.0.0.1/8', '*example.org', '']

		// Act
		const refusals = patterns.map((pattern) => () => allow(pattern))

		// Assert
		for (const refusal of refusals) expect(refusal).toThrow(/^allow: /)
	})

	test('refuse a rule with no host', () => {
		// Arrange
		const hosts: string[] = []

		// Act
		const making = () => deny(...hosts)

		// Assert
		expect(making).toThrow("deny names no host: give it one or more, such as deny('example.org').")
	})
})
