import { once } from 'node:events'
import { createServer } from 'node:http'
import { onTestFinished } from 'vitest'

/** Where the stand-in sign-in page listens: this machine only. */
const host = '127.0.0.1'

/**
 * Serves a page that stands in for a service's sign-in page, on a port of its own, so it's
 * cross-origin to the UI as a real one is. It closes once the test finishes.
 *
 * ```ts
 * const prompt = { ...awsPrompt, url: await serveSignInPage() }
 * ```
 */
export async function serveSignInPage(): Promise<string> {
	const server = createServer((_request, response) => {
		response.writeHead(200, { 'content-type': 'text/html' })
		response.end('<!doctype html><title>Sign in</title><p>Sign in here.</p>')
	})
	server.listen(0, host)
	await once(server, 'listening')
	onTestFinished(async () => {
		const closed = once(server, 'close')
		server.close()
		server.closeAllConnections()
		await closed
	})
	const address = server.address()
	if (address === null || typeof address === 'string') throw new Error('The sign-in page has no port.')
	return `http://${host}:${String(address.port)}/device`
}
