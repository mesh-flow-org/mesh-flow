import { chmod, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import path from 'node:path'
import { onTestFinished } from 'vitest'
import { temporaryDirectory } from '../temporary/temporary-directory.mts'

/**
 * The base URL of an HTTP server that answers every request with 401 and asks for Basic
 * credentials, as a code host does when it refuses a token. Closed when the test finishes.
 */
export async function refusingRemote(): Promise<string> {
	const server: Server = createServer((_request, response) => {
		response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' }).end()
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

/**
 * The path of a script that never answers and doesn't end on its own for a minute, standing in
 * for an askpass program or credential helper nobody is there to answer, such as an editor's.
 */
export async function neverAnsweringProgram(): Promise<string> {
	const file = path.join(await temporaryDirectory(), 'never-answers.sh')
	await writeFile(file, '#!/bin/sh\nsleep 60\n')
	await chmod(file, 0o755)
	return file
}
