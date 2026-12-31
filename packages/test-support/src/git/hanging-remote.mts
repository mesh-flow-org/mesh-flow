import { createServer, type Server } from 'node:http'
import { onTestFinished } from 'vitest'

/**
 * The base URL of an HTTP server that takes every request and never answers it, as a code host
 * that hangs, calling `onRequest` with each request's `Authorization` header. Closed when the test
 * finishes.
 */
export async function hangingRemote(onRequest: (authorization: string) => void = () => undefined): Promise<string> {
	const server: Server = createServer((request) => {
		onRequest(request.headers.authorization ?? '')
	})
	await new Promise<void>((resolve) => {
		server.listen(0, '127.0.0.1', resolve)
	})
	onTestFinished(
		() =>
			new Promise<void>((resolve) => {
				server.close(() => {
					resolve()
				})
				server.closeAllConnections()
			}),
	)
	const address = server.address()
	if (address === null || typeof address === 'string') throw new Error('No port.')
	return `http://127.0.0.1:${String(address.port)}`
}
