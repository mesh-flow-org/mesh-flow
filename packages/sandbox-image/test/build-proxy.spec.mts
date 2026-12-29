import { once } from 'node:events'
import { createServer as createHttpServer, request, type IncomingMessage } from 'node:http'
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { duration } from '@mesh-flow/duration'
import { settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished } from 'vitest'
import type { CheckDestination } from '../src/build-destination.mts'
import { startBuildProxy } from '../src/build-proxy.mts'

const promptly = duration.of('2s')

/** The port a server listens on. */
function portOf(server: { address: () => AddressInfo | string | null }): number {
	const address = server.address()
	if (address === null || typeof address === 'string') throw new Error('The server listens on no TCP port.')
	return address.port
}

/** Lets every destination through: the tests' servers are on loopback, which the default check refuses. */
const allowAll: CheckDestination = () => Promise.resolve({ allowed: true })

/** A TCP server that answers each line with the line in capitals. */
async function upperCaseServer(): Promise<{ readonly port: number }> {
	const sockets = new Set<Socket>()
	const server: Server = createServer((socket) => {
		sockets.add(socket)
		socket.on('data', (data) => socket.write(data.toString('utf8').toUpperCase()))
	})
	// On every address, so `localhost` reaches it whichever address it resolves to first.
	server.listen(0)
	await once(server, 'listening')
	onTestFinished(() => {
		server.close()
		for (const socket of sockets) socket.destroy()
	})
	return { port: portOf(server) }
}

/** Opens a `CONNECT` tunnel through the proxy's Unix socket, and resolves with its status and socket. */
async function tunnel(socket: string, target: string) {
	const connecting = request({ socketPath: socket, method: 'CONNECT', path: target })
	connecting.end()
	const { promise, resolve } = Promise.withResolvers<{ readonly status: number; readonly socket: Socket }>()
	connecting.once('connect', (response: IncomingMessage, tunnelSocket: Socket) => {
		onTestFinished(() => {
			tunnelSocket.destroy()
		})
		resolve({ status: response.statusCode ?? 0, socket: tunnelSocket })
	})
	return await promise
}

describe('startBuildProxy', () => {
	test('tunnels a CONNECT through its Unix socket to the destination', async ({ abortSignal }) => {
		// Arrange
		const { port } = await upperCaseServer()
		const proxy = await startBuildProxy({ folder: await temporaryDirectory(), check: allowAll, log: () => undefined, abortSignal })
		onTestFinished(() => proxy.close())

		// Act
		const opened = await tunnel(proxy.socket, `localhost:${String(port)}`)
		opened.socket.write('hello')
		const answer = await new Promise<Buffer>((resolve) => opened.socket.once('data', resolve))

		// Assert
		expect(opened.status).toBe(200)
		expect(answer.toString('utf8')).toBe('HELLO')
	})

	test('forwards a plain HTTP request in absolute form, on its loopback address too', async ({ abortSignal }) => {
		// Arrange
		const server = createHttpServer((incoming, response) => response.end(`got ${incoming.url ?? ''}`))
		server.listen(0, '127.0.0.1')
		await once(server, 'listening')
		onTestFinished(() => {
			server.close()
			server.closeAllConnections()
		})
		const target = `http://127.0.0.1:${String(portOf(server))}/debian/dists?x=1`
		const proxy = await startBuildProxy({ folder: await temporaryDirectory(), check: allowAll, log: () => undefined, abortSignal })
		onTestFinished(() => proxy.close())
		const [host, proxyPort] = proxy.address.split(':')

		// Act
		const fetching = request({ host, port: Number(proxyPort), path: target })
		fetching.end()
		const response = await new Promise<IncomingMessage>((resolve) => fetching.once('response', resolve))
		const body = (await response.toArray()).join('')

		// Assert
		expect(response.statusCode).toBe(200)
		expect(body).toBe('got /debian/dists?x=1')
	})

	test('refuses what its check refuses, with the reason, and logs it', async ({ abortSignal }) => {
		// Arrange
		const lines: string[] = []
		const proxy = await startBuildProxy({
			folder: await temporaryDirectory(),
			check: () => Promise.resolve({ allowed: false, reason: 'blocked by a test.' }),
			log: (line) => lines.push(line),
			abortSignal,
		})
		onTestFinished(() => proxy.close())

		// Act
		const opened = await tunnel(proxy.socket, 'localhost:9')

		// Assert
		expect(opened.status).toBe(403)
		expect(lines).toEqual(['Refused localhost:9: blocked by a test.'])
	})

	test('reaches the host a tunnel to an address names in its first bytes, never the address', async ({ abortSignal }) => {
		// Arrange
		const server = createHttpServer((incoming, response) => response.end(`got ${incoming.headers.host ?? ''}`))
		server.listen(0)
		await once(server, 'listening')
		onTestFinished(() => {
			server.close()
			server.closeAllConnections()
		})
		const port = portOf(server)
		const lines: string[] = []
		const proxy = await startBuildProxy({
			folder: await temporaryDirectory(),
			check: allowAll,
			log: (line) => lines.push(line),
			abortSignal,
		})
		onTestFinished(() => proxy.close())

		// Act
		// A documentation address, which nothing listens on: only the name in the request is used.
		const opened = await tunnel(proxy.socket, `192.0.2.1:${String(port)}`)
		opened.socket.write(`GET / HTTP/1.1\r\nHost: localhost:${String(port)}\r\nConnection: close\r\n\r\n`)
		const answer = Buffer.concat(await opened.socket.toArray()).toString('utf8')

		// Assert
		expect(opened.status).toBe(200)
		expect(answer).toContain(`got localhost:${String(port)}`)
		expect(lines).toEqual([`Reached localhost:${String(port)}.`])
	})

	test('drops a tunnel to an address whose first bytes name no host, and logs it', async ({ abortSignal }) => {
		// Arrange
		const lines: string[] = []
		const proxy = await startBuildProxy({
			folder: await temporaryDirectory(),
			check: allowAll,
			log: (line) => lines.push(line),
			abortSignal,
		})
		onTestFinished(() => proxy.close())
		const opened = await tunnel(proxy.socket, '192.0.2.1:22')
		const dropped = once(opened.socket, 'close')

		// Act
		opened.socket.write('SSH-2.0-OpenSSH_9.9\r\n')

		// Assert
		await expect(settlesWithin(dropped, promptly)).resolves.toBeDefined()
		expect(lines).toEqual(['Refused a connection to port 22: it named no host, as TLS or plain HTTP would.'])
	})

	test('closes promptly while a tunnel is open, and drops it', async ({ abortSignal }) => {
		// Arrange
		const { port } = await upperCaseServer()
		const proxy = await startBuildProxy({ folder: await temporaryDirectory(), check: allowAll, log: () => undefined, abortSignal })
		const opened = await tunnel(proxy.socket, `localhost:${String(port)}`)
		const dropped = once(opened.socket, 'close')

		// Act
		const closing = proxy.close()

		// Assert
		await expect(settlesWithin(closing, promptly)).resolves.toBeUndefined()
		await expect(settlesWithin(dropped, promptly)).resolves.toBeDefined()
	})

	test('stops when its abort signal aborts', async ({ abortSignal }) => {
		// Arrange
		const controller = new AbortController()
		const proxy = await startBuildProxy({
			folder: await temporaryDirectory(),
			check: allowAll,
			log: () => undefined,
			abortSignal: AbortSignal.any([abortSignal, controller.signal]),
		})

		// Act
		controller.abort(new Error('Shutting down.'))
		await proxy.close()
		const reaching = new Promise((resolve) => {
			const socket = connect(proxy.socket)
			socket.on('error', resolve)
			socket.on('connect', () => {
				socket.destroy()
				resolve(undefined)
			})
		})

		// Assert
		await expect(reaching).resolves.toBeInstanceOf(Error)
	})
})
