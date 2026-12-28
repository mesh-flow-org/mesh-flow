import { test } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished, vi } from 'vitest'
import { baseImageDigest } from '../src/base-image-digest.mts'

const digest = `sha256:${'e'.repeat(64)}`

/** Answers fetch calls with `answer`, and keeps each request. */
function stubFetch(answer: (url: string, init: RequestInit | undefined) => Response) {
	const requests: { url: string; authorization: string | undefined }[] = []
	vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) => {
		const url = String(input)
		const headers = new Headers(init?.headers)
		requests.push({ url, authorization: headers.get('authorization') ?? undefined })
		return Promise.resolve(answer(url, init))
	})
	onTestFinished(() => {
		vi.unstubAllGlobals()
	})
	return requests
}

describe('baseImageDigest', () => {
	test("asks the registry for the tag's digest, with the anonymous token it asks for", async ({ abortSignal }) => {
		// Arrange
		const challenge = 'Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:library/node:pull"'
		const requests = stubFetch((url, init) => {
			if (url.startsWith('https://auth.docker.io/token')) return Response.json({ token: 'pull-token' })
			const authorized = new Headers(init?.headers).has('authorization')
			return authorized
				? new Response(null, { status: 200, headers: { 'docker-content-digest': digest } })
				: new Response(null, { status: 401, headers: { 'www-authenticate': challenge } })
		})

		// Act
		const found = await baseImageDigest('node:26-slim', abortSignal)

		// Assert
		expect(found).toEqual({ success: true, digest })
		expect(requests).toEqual([
			{ url: 'https://registry-1.docker.io/v2/library/node/manifests/26-slim', authorization: undefined },
			{ url: 'https://auth.docker.io/token?service=registry.docker.io&scope=repository%3Alibrary%2Fnode%3Apull', authorization: undefined },
			{ url: 'https://registry-1.docker.io/v2/library/node/manifests/26-slim', authorization: 'Bearer pull-token' },
		])
	})

	test('takes a pinned digest as it is, without asking', async ({ abortSignal }) => {
		// Arrange
		const requests = stubFetch(() => new Response(null, { status: 500 }))

		// Act
		const found = await baseImageDigest(`node@${digest}`, abortSignal)

		// Assert
		expect(found).toEqual({ success: true, digest })
		expect(requests).toEqual([])
	})

	test("says why when the registry can't tell", async ({ abortSignal }) => {
		// Arrange
		stubFetch(() => new Response(null, { status: 404 }))

		// Act
		const found = await baseImageDigest('ghcr.io/team/tools:1', abortSignal)

		// Assert
		expect(found).toEqual({ success: false, problem: 'ghcr.io answered 404 for ghcr.io/team/tools:1, without its digest.' })
	})
})
