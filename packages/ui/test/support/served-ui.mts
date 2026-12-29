import { writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { temporaryDirectory } from '@mesh-flow/test-support'
import { onTestFinished } from 'vitest'
import { serveUiFrom } from '../../src/_module/server.mts'
import { sharedVersionsFileName } from '../../src/server/shared-versions-file.mts'
import { accessCookieName } from '../../src/server/ui-access.mts'

/** The page a test serves instead of the built one. */
export const testPage = '<!doctype html><title>test page</title>'

/** The versions of the shared packages the test page was built with. */
export const testVersions = { '@rooted/components': '1.0.0-beta.17', zod: '4.6.7' }

/** A UI served on a fresh home with no engine, and a stand-in page; closed when the test ends. */
export async function servedUi(
	options: {
		readonly home?: string
		readonly port?: number
		readonly strictPort?: boolean
		readonly page?: string
		readonly connectorsFrom?: string
	} = {},
) {
	const { home = await temporaryDirectory(), page = testPage, ...listening } = options
	const assets = await temporaryDirectory()
	await writeFile(path.join(assets, 'index.html'), page)
	await writeFile(path.join(assets, sharedVersionsFileName), JSON.stringify(testVersions))
	const stopping = new AbortController()
	const served = await serveUiFrom(assets, { home, keychain: false, port: 0, ...listening, abortSignal: stopping.signal })
	onTestFinished(async () => {
		stopping.abort()
		await served.closed
	})
	const url = new URL(served.url)
	const token = url.searchParams.get('token') ?? ''
	const cookieName = accessCookieName(url.host)
	const swapped = await send(url, `/?token=${token}`)
	const cookie = (swapped.headers['set-cookie']?.[0] ?? '').split(';')[0] ?? ''
	return { home, assets, served, stopping, url, token, cookieName, cookie }
}

/** What a request got back. */
export interface Received {
	readonly status: number
	readonly headers: Readonly<Record<string, string | string[] | undefined>>
	readonly body: string
}

/** One request with exactly these headers, `Host` included, which `fetch` doesn't let a caller set. */
export function send(
	url: URL,
	route: string,
	options: {
		readonly method?: string
		readonly headers?: Record<string, string>
		readonly body?: string
		readonly abortSignal?: AbortSignal
	} = {},
): Promise<Received> {
	return new Promise((resolve, reject) => {
		const outgoing = request(
			{
				host: url.hostname,
				port: url.port,
				path: route,
				method: options.method ?? 'GET',
				headers: { host: url.host, ...options.headers },
				signal: options.abortSignal ?? duration.of('10s').toAbortSignal(),
			},
			(response) => {
				const chunks: Buffer[] = []
				response.on('data', (chunk: Buffer) => chunks.push(chunk))
				response.on('error', reject)
				response.on('end', () => {
					resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') })
				})
			},
		)
		outgoing.on('error', reject)
		outgoing.end(options.body)
	})
}
