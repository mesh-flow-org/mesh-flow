import { once } from 'node:events'
import { readdir } from 'node:fs/promises'
import { createServer as createHttpServer, request, type IncomingMessage, type RequestListener } from 'node:http'
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { setTimeout } from 'node:timers/promises'
import { duration } from '@mesh-flow/duration'
import { neverSettles, settlesWithin, test } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished } from 'vitest'
import { anyHost, type CheckDestination } from '../src/build-destination.mts'
import { folderPrefix, startBuildProxy, type BuildProxy, type BuildProxyOptions } from '../src/build-proxy.mts'
import { badGateway, connectionEstablished, forbidden } from '../src/proxy-status.mts'
import { maximumRecordLength, recordHeaderLength } from '../src/server-name-in.mts'

/** How soon the proxy has to have stopped, or dropped a connection. */
const promptly = duration.of('2s')

/** How long a check that settles late gets to open something, if it wrongly could. */
const settleTime = duration.of('500ms')

/** How long a slow client waits before it reads: long enough for the other end to send all and close. */
const slowClientPause = duration.of('500ms')

/** How long a slow client waits between two reads. */
const slowReadPause = duration.of('1ms')

/** How long a slow client may take for a whole download. */
const slowDownloadLimit = duration.of('10s')

/** A port nothing is expected to listen on, for a target the check refuses anyway. */
const discardPort = 9

/** The status of an answer that went through. */
const ok = 200

/** A body length longer than the part a destination that breaks off sends. */
const promisedLength = 100

/** An HTTP answer's status for an upload the server won't take. */
const contentTooLarge = 413

/** More than the sockets between a client and a server hold, so an upload that isn't read stops. */
const largeUploadLength = 30_000_000

/** A download that takes a slow client many reads. */
const largeDownloadLength = 3_000_000

/** Downloads around what the sockets of a tunnel hold, some of which end while a slow client still has bytes to read. */
const slowDownloadLengths = Array.from({ length: 100 }, (_, index) => 8 * 1024 * (index + 1))

/** A documentation address, which nothing listens on: a tunnel to it only uses the name sent in it. */
const unreachableAddress = '192.0.2.1'

/** The port of HTTPS. */
const httpsPort = 443

/** More than a tunnel's first bytes may be before they name a host: more than a whole TLS record. */
const oversizedFirstBytes = maximumRecordLength + recordHeaderLength + 1

/** A name that never resolves: `.invalid` is reserved for that. */
const unresolvableName = 'nothing.invalid'

/** The port of a protocol that names no host in its first bytes. */
const sshPort = 22

/** A destination the check only looks at. A tunnel to an address would wait for a name, so it's a name. */
const lookedAtTarget = 'localhost:80'

/** The port a server listens on. */
function portOf(server: { address: () => AddressInfo | string | null }): number {
	const address = server.address()
	if (address === null || typeof address === 'string') throw new Error('The server listens on no TCP port.')
	return address.port
}

/** Lets every destination through: the tests' servers are on loopback, which the default check refuses. */
const allowAll: CheckDestination = () => Promise.resolve({ allowed: true })

/** The folders build proxies keep their sockets in, right now. */
async function proxyFolders(): Promise<string[]> {
	return (await readdir(tmpdir())).filter((name) => name.startsWith(folderPrefix))
}

/** A build proxy for one test, closed when it ends. */
async function testProxy(options: Partial<BuildProxyOptions> & Pick<BuildProxyOptions, 'abortSignal'>): Promise<BuildProxy> {
	const proxy = await startBuildProxy({ checkHost: anyHost, checkDestination: allowAll, log: () => undefined, ...options })
	onTestFinished(() => proxy.close())
	return proxy
}

/** A TCP server on loopback that answers each line with the line in capitals. */
async function upperCaseServer(): Promise<{ readonly port: number; readonly connections: Set<Socket> }> {
	const connections = new Set<Socket>()
	const server: Server = createServer((socket) => {
		connections.add(socket)
		socket.on('close', () => connections.delete(socket))
		socket.on('data', (data) => socket.write(data.toString('utf8').toUpperCase()))
	})
	// On every address, so `localhost` reaches it whichever address it resolves to first.
	server.listen(0)
	await once(server, 'listening')
	onTestFinished(() => {
		server.close()
		for (const socket of connections) socket.destroy()
	})
	return { port: portOf(server), connections }
}

/**
 * An HTTP server that answers with `handler`, on IPv4 loopback, or on every interface for a test
 * that reaches it by the name `localhost`, which may resolve to IPv6 first. It closes once the
 * test is done.
 */
async function httpServer(handler: RequestListener, { everyInterface = false } = {}): Promise<{ readonly port: number }> {
	const server = createHttpServer(handler)
	if (everyInterface) server.listen(0)
	else server.listen(0, '127.0.0.1')
	await once(server, 'listening')
	onTestFinished(() => {
		server.close()
		server.closeAllConnections()
	})
	return { port: portOf(server) }
}

/** A TCP server on loopback that handles each connection with `handler`, for what an HTTP server wouldn't send or show. */
async function rawServer(handler: (socket: Socket) => void): Promise<{ readonly port: number }> {
	const server = createServer((socket) => {
		socket.on('error', () => undefined)
		onTestFinished(() => {
			socket.destroy()
		})
		handler(socket)
	})
	server.listen(0)
	await once(server, 'listening')
	onTestFinished(() => {
		server.close()
	})
	return { port: portOf(server) }
}

/** An HTTP server on loopback that answers with the `Host` it was sent and the path it was asked for. */
async function echoingHttpServer(): Promise<{ readonly port: number }> {
	return await httpServer((incoming, response) => response.end(`${incoming.headers.host ?? ''} ${incoming.url ?? ''}`))
}

/** A plain connection to the proxy's loopback address, destroyed once the test is done. */
function connectThroughLoopback(address: string): Socket {
	const [host, port] = address.split(':')
	const socket = connect({ host, port: Number(port) })
	onTestFinished(() => {
		socket.destroy()
	})
	return socket
}

/** What a `CONNECT` through the proxy's Unix socket answered: its status, and the tunnel's socket. */
interface OpenedTunnel {
	readonly status: number
	readonly socket: Socket
}

/** Opens a `CONNECT` tunnel through the proxy's Unix socket. */
async function openTunnel(socket: string, target: string): Promise<OpenedTunnel> {
	const connecting = request({ socketPath: socket, method: 'CONNECT', path: target })
	connecting.end()
	const { promise, resolve } = Promise.withResolvers<OpenedTunnel>()
	connecting.once('connect', (response: IncomingMessage, tunnelSocket: Socket, head: Buffer) => {
		// What the destination sent right away came with the answer.
		tunnelSocket.unshift(head)
		onTestFinished(() => {
			tunnelSocket.destroy()
		})
		resolve({ status: response.statusCode ?? 0, socket: tunnelSocket })
	})
	return await promise
}

/** Sends a request for `path` through the proxy's loopback address, and resolves with its status and body. */
async function throughLoopback(
	address: string,
	path: string,
	headers: Record<string, string> = {},
): Promise<{ readonly status: number | undefined; readonly body: string }> {
	const [host, port] = address.split(':')
	const { promise, resolve } = Promise.withResolvers<IncomingMessage>()
	const fetching = request({ host, port: Number(port), path, headers }, resolve)
	fetching.end()
	const answer = await promise
	return { status: answer.statusCode, body: (await answer.toArray()).join('') }
}

describe('startBuildProxy', () => {
	test('tunnels a CONNECT through its Unix socket to the destination', async ({ abortSignal }) => {
		// Arrange
		const { port } = await upperCaseServer()
		const proxy = await testProxy({ abortSignal })

		// Act
		const opened = await openTunnel(proxy.socket, `localhost:${String(port)}`)
		const { promise: answering, resolve } = Promise.withResolvers<Buffer>()
		opened.socket.once('data', resolve)
		opened.socket.write('hello')
		const answer = await answering

		// Assert
		expect(opened.status).toBe(connectionEstablished)
		expect(String(answer)).toBe('HELLO')
	})

	test('takes a CONNECT to port 80, which a URL would leave out', async ({ abortSignal }) => {
		// Arrange
		const targets: string[] = []
		const proxy = await testProxy({
			checkDestination: (destination) => {
				targets.push(`${destination.host}:${String(destination.port)}`)
				return Promise.resolve({ allowed: false, reason: 'only looked at.' })
			},
			abortSignal,
		})

		// Act
		const opened = await openTunnel(proxy.socket, lookedAtTarget)

		// Assert
		expect(opened.status).toBe(forbidden)
		expect(targets).toEqual([lookedAtTarget])
	})

	test('forwards a plain HTTP request in absolute form, with the Host its URL names', async ({ abortSignal }) => {
		// Arrange
		const { port } = await echoingHttpServer()
		const proxy = await testProxy({ abortSignal })
		const target = `http://127.0.0.1:${String(port)}/debian/dists?x=1`

		// Act
		const answer = await throughLoopback(proxy.address, target, { host: 'internal.example', 'proxy-authorization': 'Basic eA==' })

		// Assert
		expect(answer).toEqual({ status: ok, body: `127.0.0.1:${String(port)} /debian/dists?x=1` })
	})

	test('sends a body that came in chunks on in chunks, also with a GET, so it is no request of its own', async ({ abortSignal }) => {
		// Arrange
		const asked: string[] = []
		const server = await httpServer((incoming, response) => {
			asked.push(`${incoming.method ?? ''} ${incoming.url ?? ''}`)
			incoming.resume()
			response.end('answered')
		})
		const proxy = await testProxy({ abortSignal })
		const smuggled = 'GET /secret HTTP/1.1\r\nHost: other.example\r\n\r\n'
		const client = connectThroughLoopback(proxy.address)

		// Act
		client.write(
			[
				`GET http://127.0.0.1:${String(server.port)}/ HTTP/1.1`,
				'Host: proxy.example',
				'Transfer-Encoding: chunked',
				'Connection: close',
				'',
				smuggled.length.toString(16),
				smuggled,
				'0',
				'',
				'',
			].join('\r\n'),
		)
		const answer = Buffer.concat(await client.toArray()).toString('utf8')

		// Assert
		expect(answer).toContain('answered')
		expect(asked).toEqual(['GET /'])
	})

	test("sends a body's length on when Connection names it, so the body is no request of its own", async ({ abortSignal }) => {
		// Arrange
		const smuggled = 'GET /secret HTTP/1.1\r\nHost: other.example\r\n\r\n'
		let received = ''
		const server = await rawServer((socket) => {
			socket.on('data', (data) => {
				received += data.toString('utf8')
				if (received.includes(smuggled)) socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n')
			})
		})
		const proxy = await testProxy({ abortSignal })
		const client = connectThroughLoopback(proxy.address)

		// Act
		client.write(
			[
				`GET http://127.0.0.1:${String(server.port)}/ HTTP/1.1`,
				'Host: proxy.example',
				`Content-Length: ${String(smuggled.length)}`,
				'Connection: close, content-length',
				'',
				smuggled,
			].join('\r\n'),
		)
		await client.toArray()

		// Assert
		expect(received).toContain(`content-length: ${String(smuggled.length)}\r\n`)
	})

	test("answers 502 for an answer that can't be passed on", async ({ abortSignal }) => {
		// Arrange
		const proxy = await testProxy({ abortSignal })
		const servers = await Promise.all(
			[
				'HTTP/1.1 099 Low',
				'HTTP/1.1 000 None',
				'HTTP/1.1 101 Switching Protocols',
				'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: other',
			].map((head) => rawServer((socket) => socket.once('data', () => socket.end(`${head}\r\n\r\n`)))),
		)

		// Act
		const answers = await Promise.all(
			servers.map(({ port }) => settlesWithin(throughLoopback(proxy.address, `http://127.0.0.1:${String(port)}/`), promptly)),
		)

		// Assert
		expect(answers.map(({ status }) => status)).toEqual([badGateway, badGateway, badGateway, badGateway])
	})

	test("takes the rest of an upload the destination doesn't wait for", async ({ abortSignal }) => {
		// Arrange
		const server = await rawServer((socket) =>
			socket.once('data', () => {
				socket.pause()
				socket.write(`HTTP/1.1 ${String(contentTooLarge)} Content Too Large\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
			}),
		)
		const proxy = await testProxy({ abortSignal })
		const [host, port] = proxy.address.split(':')
		const uploading = request({ host, port: Number(port), method: 'POST', path: `http://127.0.0.1:${String(server.port)}/` })
		const { promise: answered, resolve } = Promise.withResolvers<IncomingMessage>()
		uploading.once('response', resolve)
		const uploaded = once(uploading, 'finish')

		// Act
		uploading.end(Buffer.alloc(largeUploadLength))

		// Assert
		await expect(settlesWithin(uploaded, promptly)).resolves.toBeDefined()
		const answer = await settlesWithin(answered, promptly)
		expect(answer.resume().statusCode).toBe(contentTooLarge)
	})

	test('gives a client that reads slowly all a tunnel brought before its other end closed', async ({ abortSignal }) => {
		// Arrange
		const proxy = await testProxy({ abortSignal })
		const tunnels = await Promise.all(
			slowDownloadLengths.map(async (length) => {
				const { port } = await rawServer((socket) => socket.end(Buffer.alloc(length)))
				return (await openTunnel(proxy.socket, `localhost:${String(port)}`)).socket
			}),
		)

		// Act
		for (const socket of tunnels) socket.pause()
		await setTimeout(slowClientPause.to('ms'))
		const received = await Promise.all(tunnels.map(async (socket) => Buffer.concat(await socket.toArray()).length))

		// Assert
		expect(received).toEqual(slowDownloadLengths)
	})

	test('gives a slow client the whole download, also when it still sends after the other end closed', async ({ abortSignal }) => {
		// Arrange
		const { port } = await rawServer((socket) => socket.resume().end(Buffer.alloc(largeDownloadLength)))
		const proxy = await testProxy({ abortSignal })
		const client = connectThroughLoopback(proxy.address)
		client.write(`CONNECT localhost:${String(port)} HTTP/1.1\r\n\r\n`)
		let received = 0

		// Act
		await settlesWithin(
			(async () => {
				for await (const chunk of client as AsyncIterable<Buffer>) {
					received += chunk.length
					client.write('.')
					await setTimeout(slowReadPause.to('ms'))
				}
			})(),
			slowDownloadLimit,
		)

		// Assert
		// The proxy's own answer, which opens the tunnel, comes before it.
		expect(received).toBeGreaterThan(largeDownloadLength)
	})

	test('refuses what its check refuses, with the reason, and logs it', async ({ abortSignal }) => {
		// Arrange
		const lines: string[] = []
		const proxy = await testProxy({
			checkDestination: () => Promise.resolve({ allowed: false, reason: 'blocked by a test.' }),
			log: (line) => lines.push(line),
			abortSignal,
		})

		// Act
		const opened = await openTunnel(proxy.socket, `localhost:${String(discardPort)}`)

		// Assert
		expect(opened.status).toBe(forbidden)
		expect(lines).toEqual([`Refused localhost:${String(discardPort)}: blocked by a test.`])
		expect(proxy.refusals()).toEqual(lines)
	})

	test('reaches the host a tunnel to an address names in its first bytes, never the address', async ({ abortSignal }) => {
		// Arrange
		const { port } = await httpServer((incoming, response) => response.end(`got ${incoming.headers.host ?? ''}`), {
			everyInterface: true,
		})
		const lines: string[] = []
		const proxy = await testProxy({ log: (line) => lines.push(line), abortSignal })

		// Act
		const opened = await openTunnel(proxy.socket, `${unreachableAddress}:${String(port)}`)
		opened.socket.write(`GET / HTTP/1.1\r\nHost: localhost:${String(port)}\r\nConnection: close\r\n\r\n`)
		const answer = Buffer.concat(await opened.socket.toArray()).toString('utf8')

		// Assert
		expect(opened.status).toBe(connectionEstablished)
		expect(answer).toContain(`got localhost:${String(port)}`)
		expect(lines).toEqual([`Reached localhost:${String(port)}.`])
	})

	test('drops a tunnel to an address whose first bytes name no host, and logs it', async ({ abortSignal }) => {
		// Arrange
		const lines: string[] = []
		const proxy = await testProxy({ log: (line) => lines.push(line), abortSignal })
		const opened = await openTunnel(proxy.socket, `${unreachableAddress}:${String(sshPort)}`)
		const dropped = once(opened.socket, 'close')

		// Act
		opened.socket.write('SSH-2.0-OpenSSH_9.9\r\n')

		// Assert
		await expect(settlesWithin(dropped, promptly)).resolves.toBeDefined()
		expect(lines).toEqual([`Refused a connection to port ${String(sshPort)}: it named no host, as TLS or plain HTTP would.`])
	})

	test('drops a tunnel to an address at once when the client stops sending before it names a host', async ({ abortSignal }) => {
		// Arrange
		const lines: string[] = []
		const proxy = await testProxy({ log: (line) => lines.push(line), abortSignal })
		const opened = await openTunnel(proxy.socket, `${unreachableAddress}:${String(httpsPort)}`)
		const dropped = once(opened.socket, 'close')

		// Act
		opened.socket.end('GET / HTTP/1.1\r\n')

		// Assert
		await expect(settlesWithin(dropped, promptly)).resolves.toBeDefined()
		expect(lines).toEqual([`Refused a connection to port ${String(httpsPort)}: it named no host before it stopped sending.`])
	})

	test('closes promptly while a tunnel to an address waits for its first bytes', async ({ abortSignal }) => {
		// Arrange
		const proxy = await testProxy({ abortSignal })
		const opened = await openTunnel(proxy.socket, `${unreachableAddress}:${String(httpsPort)}`)
		const dropped = once(opened.socket, 'close')

		// Act
		const closing = proxy.close()

		// Assert
		await expect(settlesWithin(closing, promptly)).resolves.toBeUndefined()
		await expect(settlesWithin(dropped, promptly)).resolves.toBeDefined()
	})

	test('drops a tunnel to an address whose first bytes outgrow a ClientHello without naming a host', async ({ abortSignal }) => {
		// Arrange
		const lines: string[] = []
		const proxy = await testProxy({ log: (line) => lines.push(line), abortSignal })
		const opened = await openTunnel(proxy.socket, `${unreachableAddress}:${String(httpsPort)}`)
		const dropped = once(opened.socket, 'close')

		// Act
		opened.socket.write(`GET /${'a'.repeat(oversizedFirstBytes)}`)

		// Assert
		await expect(settlesWithin(dropped, promptly)).resolves.toBeDefined()
		expect(lines).toEqual([`Refused a connection to port ${String(httpsPort)}: it named no host, as TLS or plain HTTP would.`])
	})

	test('never looks up a name its host check refuses, and logs the refusal', async ({ abortSignal }) => {
		// Arrange
		const lines: string[] = []
		const destinations: string[] = []
		const proxy = await testProxy({
			checkHost: () => ({ allowed: false, reason: 'not on the list.' }),
			checkDestination: (destination) => {
				destinations.push(destination.host)
				return Promise.resolve({ allowed: true })
			},
			log: (line) => lines.push(line),
			abortSignal,
		})

		// Act
		const opened = await openTunnel(proxy.socket, `${unresolvableName}:${String(httpsPort)}`)

		// Assert
		expect(opened.status).toBe(forbidden)
		expect(destinations).toEqual([])
		expect(lines).toEqual([`Refused ${unresolvableName}:${String(httpsPort)}: not on the list.`])
	})

	test("answers 502 for a name it can't look up, and logs the refusal", async ({ abortSignal }) => {
		// Arrange
		const lines: string[] = []
		const proxy = await testProxy({ log: (line) => lines.push(line), abortSignal })

		// Act
		const opened = await openTunnel(proxy.socket, `${unresolvableName}:${String(httpsPort)}`)

		// Assert
		expect(opened.status).toBe(badGateway)
		expect(lines).toHaveLength(1)
		expect(lines[0]?.startsWith(`Refused ${unresolvableName}:${String(httpsPort)}: ${unresolvableName} can't be looked up: `)).toBe(true)
	})

	test('answers 502 when the destination takes no connection', async ({ abortSignal }) => {
		// Arrange
		const unused = createServer()
		unused.listen(0)
		await once(unused, 'listening')
		const freePort = portOf(unused)
		await new Promise((resolve) => unused.close(resolve))
		const proxy = await testProxy({ abortSignal })

		// Act
		const opened = await openTunnel(proxy.socket, `localhost:${String(freePort)}`)

		// Assert
		expect(opened.status).toBe(badGateway)
	})

	test('answers 502 when its check fails, and goes on', async ({ abortSignal }) => {
		// Arrange
		const lines: string[] = []
		const proxy = await testProxy({
			checkDestination: () => Promise.reject(new Error('The blocklist is down.')),
			log: (line) => lines.push(line),
			abortSignal,
		})

		// Act
		const opened = await openTunnel(proxy.socket, lookedAtTarget)
		const forwarded = await throughLoopback(proxy.address, `http://${lookedAtTarget}/`)

		// Assert
		expect(opened.status).toBe(badGateway)
		expect(forwarded.status).toBe(badGateway)
		expect(lines).toEqual([
			`Refused ${lookedAtTarget}: The destination check failed: The blocklist is down.`,
			`Refused ${lookedAtTarget}: The destination check failed: The blocklist is down.`,
		])
	})

	test('answers 502 when its check throws before it returns a promise', async ({ abortSignal }) => {
		// Arrange
		const lines: string[] = []
		const proxy = await testProxy({
			checkDestination: () => {
				throw new Error('The blocklist is down.')
			},
			log: (line) => lines.push(line),
			abortSignal,
		})

		// Act
		const opened = await openTunnel(proxy.socket, lookedAtTarget)

		// Assert
		expect(opened.status).toBe(badGateway)
		expect(lines).toEqual([`Refused ${lookedAtTarget}: The destination check failed: The blocklist is down.`])
	})

	test('logs no refusal for a check it stopped by closing', async ({ abortSignal }) => {
		// Arrange
		const lines: string[] = []
		const checking = Promise.withResolvers<undefined>()
		const proxy = await testProxy({
			checkDestination: (_destination, givenAbortSignal) => {
				checking.resolve(undefined)
				return new Promise((_resolve, reject) => {
					givenAbortSignal.addEventListener('abort', () => {
						reject(new Error('The check was stopped.'))
					})
				})
			},
			log: (line) => lines.push(line),
			abortSignal,
		})
		const connecting = request({ socketPath: proxy.socket, method: 'CONNECT', path: lookedAtTarget })
		connecting.on('error', () => undefined)
		connecting.end()
		await checking.promise

		// Act
		await proxy.close()
		await setTimeout(settleTime.to('ms'))

		// Assert
		expect(lines).toEqual([])
	})

	test('cuts a plain HTTP answer off when the destination breaks off mid-answer', async ({ abortSignal }) => {
		// Arrange
		const server = await httpServer((_incoming, response) => {
			response.writeHead(ok, { 'content-length': String(promisedLength) })
			response.write('partial')
			setImmediate(() => response.socket?.destroy())
		})
		const proxy = await testProxy({ abortSignal })
		const [host, port] = proxy.address.split(':')

		// Act
		const answering = Promise.withResolvers<IncomingMessage>()
		request({ host, port: Number(port), path: `http://127.0.0.1:${String(server.port)}/` }, answering.resolve).end()
		const answer = await answering.promise
		// The cut-off answer errors, and is read to its end.
		answer.on('error', () => undefined)
		answer.resume()
		const cutOff = new Promise<boolean>((resolve) => {
			answer.once('close', () => {
				resolve(answer.complete)
			})
		})

		// Assert
		await expect(settlesWithin(cutOff, promptly)).resolves.toBe(false)
	})

	test('closes promptly while a tunnel is open, and drops both ends', async ({ abortSignal }) => {
		// Arrange
		const { port, connections } = await upperCaseServer()
		const proxy = await testProxy({ abortSignal })
		const opened = await openTunnel(proxy.socket, `localhost:${String(port)}`)
		const dropped = once(opened.socket, 'close')

		// Act
		const closing = proxy.close()

		// Assert
		await expect(settlesWithin(closing, promptly)).resolves.toBeUndefined()
		await expect(settlesWithin(dropped, promptly)).resolves.toBeDefined()
		await expect.poll(() => connections.size).toBe(0)
	})

	test('closes promptly while a check never settles', async ({ abortSignal }) => {
		// Arrange
		const checking = Promise.withResolvers<undefined>()
		let checkAbortSignal: AbortSignal | undefined
		const proxy = await testProxy({
			checkDestination: (_destination, givenAbortSignal) => {
				checkAbortSignal = givenAbortSignal
				checking.resolve(undefined)
				return neverSettles()
			},
			abortSignal,
		})
		const connecting = request({ socketPath: proxy.socket, method: 'CONNECT', path: `localhost:${String(discardPort)}` })
		connecting.on('error', () => undefined)
		const dropped = new Promise((resolve) => connecting.once('close', resolve))
		connecting.end()
		await checking.promise

		// Act
		const closing = proxy.close()

		// Assert
		await expect(settlesWithin(closing, promptly)).resolves.toBeUndefined()
		await expect(settlesWithin(dropped, promptly)).resolves.toBeUndefined()
		expect(checkAbortSignal?.aborted).toBe(true)
	})

	test('opens nothing for a check that allows only once the proxy has closed', async ({ abortSignal }) => {
		// Arrange
		const { port, connections } = await upperCaseServer()
		const checking = Promise.withResolvers<undefined>()
		const allowing = Promise.withResolvers<{ readonly allowed: true }>()
		const proxy = await testProxy({
			checkDestination: () => {
				checking.resolve(undefined)
				return allowing.promise
			},
			abortSignal,
		})
		const connecting = request({ socketPath: proxy.socket, method: 'CONNECT', path: `localhost:${String(port)}` })
		connecting.on('error', () => undefined)
		connecting.end()
		await checking.promise
		await proxy.close()

		// Act
		allowing.resolve({ allowed: true })
		await setTimeout(settleTime.to('ms'))

		// Assert
		expect(connections.size).toBe(0)
	})

	test('rejects, and leaves nothing behind, when aborted while it starts', async ({ abortSignal }) => {
		// Arrange
		const abortController = new AbortController()
		const reason = new Error('Shutting down.')
		const before = await proxyFolders()

		// Act
		const starting = startBuildProxy({
			checkHost: anyHost,
			checkDestination: allowAll,
			log: () => undefined,
			abortSignal: AbortSignal.any([abortSignal, abortController.signal]),
		})
		abortController.abort(reason)

		// Assert
		await expect(starting).rejects.toBe(reason)
		expect((await proxyFolders()).filter((name) => !before.includes(name))).toEqual([])
	})

	test('stops when its abort signal aborts', async ({ abortSignal }) => {
		// Arrange
		const abortController = new AbortController()
		const proxy = await testProxy({ abortSignal: AbortSignal.any([abortSignal, abortController.signal]) })
		const reaches = () =>
			new Promise<boolean>((resolve) => {
				const socket = connect(proxy.socket)
				socket.on('error', () => {
					resolve(false)
				})
				socket.on('connect', () => {
					socket.destroy()
					resolve(true)
				})
			})

		// Act
		abortController.abort(new Error('Shutting down.'))

		// Assert
		await expect.poll(reaches, { timeout: promptly.to('ms') }).toBe(false)
	})
})
