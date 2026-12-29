import { lookup } from 'node:dns/promises'
import { rm } from 'node:fs/promises'
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { connect, isIP, type AddressInfo, type Socket } from 'node:net'
import path from 'node:path'
import type { Duplex } from 'node:stream'
import { duration } from '@mesh-flow/duration'
import type { CheckDestination, DestinationCheck } from './build-destination.mts'
import { hostNameIn } from './host-name-in.mts'
import { messageOf } from './message-of.mts'

/** What a {@link startBuildProxy} serves, and how it decides. */
export interface BuildProxyOptions {
	/** A folder of its own, with a short path: its Unix socket goes in it, and Unix socket paths are short. */
	readonly folder: string
	/** Whether a build step may reach a destination. */
	readonly check: CheckDestination
	/** Hears each destination reached, once, and each one refused. */
	readonly log: (line: string) => void
	/** Stops the proxy, as {@link BuildProxy.close} does. */
	readonly abortSignal: AbortSignal
}

/** Where a build reaches the build proxy: the only way out of a build sandbox. */
export interface BuildProxyEndpoints {
	/** Its Unix socket, which a forwarder in a build sandbox forwards to; on Windows, a named pipe. */
	readonly socket: string
	/** Where it listens on loopback, `127.0.0.1:<port>`, for a backend that proxies a sandbox's connections itself. */
	readonly address: string
}

/** A running build proxy. */
export interface BuildProxy extends BuildProxyEndpoints {
	/** Stops listening and drops every connection. */
	readonly close: () => Promise<void>
}

/** The name of the proxy's socket in its folder. */
const socketName = 'proxy.sock'

/** Where Windows keeps named pipes. */
const windowsPipes = '\\\\.\\pipe\\'

/** Where the proxy listens for a backend's own outbound proxying: loopback only. */
const loopback = '127.0.0.1'

/** How long a client may take to name its host over a tunnel to an address. */
const firstBytesTimeout = duration.of('10s')

/**
 * How many bytes a client may send over a tunnel to an address before it names its host: the
 * largest TLS record, 16 KiB and its 5-byte header, which holds a whole ClientHello.
 */
const maximumFirstBytes = 16 * 1024 + 5

/** The port of a plain HTTP request that names none. */
const httpPort = 80

/**
 * Starts the proxy every build step reaches the network through, as `HTTP_PROXY` and
 * `HTTPS_PROXY`: `CONNECT` tunnels for HTTPS and any other TCP, and plain HTTP requests in absolute
 * form. It resolves each host itself and asks `check` before it connects, so a build reaches only
 * what the check allows, by the addresses it checked.
 */
export async function startBuildProxy(options: BuildProxyOptions): Promise<BuildProxy> {
	options.abortSignal.throwIfAborted()
	const tunnels = new Set<Duplex>()
	const reached = new Set<string>()

	const decide = async (host: string, port: number): Promise<{ readonly address: string } | { readonly refused: string }> => {
		const addresses = isIP(host) === 0 ? (await lookup(host, { all: true })).map((entry) => entry.address) : [host]
		const [address] = addresses
		if (address === undefined) return { refused: `${host} has no address.` }
		const checked: DestinationCheck = await options.check({ host, port, addresses }, options.abortSignal)
		if (!checked.allowed) {
			options.log(`Refused ${host}:${String(port)}: ${checked.reason}`)
			return { refused: checked.reason }
		}
		const destination = `${host}:${String(port)}`
		if (!reached.has(destination)) {
			reached.add(destination)
			options.log(`Reached ${destination}.`)
		}
		return { address }
	}

	const onConnect = (request: IncomingMessage, client: Duplex, head: Buffer) => {
		tunnels.add(client)
		client.on('error', () => undefined)
		client.on('close', () => tunnels.delete(client))
		const target = parseAuthority(request.url ?? '')
		if (target === undefined) {
			client.end('HTTP/1.1 400 Bad Request\r\n\r\n')
			return
		}
		if (isIP(target.host) !== 0) {
			tunnelByName(client, target.port, head)
			return
		}
		decide(target.host, target.port).then(
			(decision) => {
				if ('refused' in decision) {
					client.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\n\r\n${decision.refused}\n`)
					return
				}
				const upstream: Socket = connect({ host: decision.address, port: target.port })
				tunnels.add(upstream)
				upstream.on('close', () => tunnels.delete(upstream))
				upstream.on('error', () => {
					client.destroy()
				})
				client.on('close', () => upstream.destroy())
				upstream.on('connect', () => {
					client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
					if (head.length > 0) upstream.write(head)
					upstream.pipe(client)
					client.pipe(upstream)
				})
			},
			(error: unknown) => {
				client.end(`HTTP/1.1 502 Bad Gateway\r\ncontent-type: text/plain\r\n\r\n${messageOf(error)}\n`)
			},
		)
	}

	/**
	 * A tunnel to an address, as a backend that resolves names itself asks for: the tunnel opens
	 * first, and the name the client sends in it, in its TLS ClientHello or its HTTP `Host`, is what
	 * is checked, resolved here and connected to. The address the client asked for is never used, so
	 * a client that names an allowed host only ever reaches that host.
	 */
	const tunnelByName = (client: Duplex, port: number, head: Buffer) => {
		client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
		let received = head
		const timer = setTimeout(() => {
			refuseTunnel(`Refused a connection to port ${String(port)}: it named no host within ${firstBytesTimeout.toString()}.`)
		}, firstBytesTimeout.to('ms'))
		const refuseTunnel = (line: string) => {
			clearTimeout(timer)
			client.off('data', onData)
			options.log(line)
			client.destroy()
		}
		const onData = (chunk: Buffer) => {
			received = Buffer.concat([received, chunk])
			read()
		}
		const read = () => {
			const reading = hostNameIn(received)
			if ('incomplete' in reading && received.length < maximumFirstBytes) return
			clearTimeout(timer)
			client.off('data', onData)
			client.pause()
			if (!('name' in reading)) {
				refuseTunnel(`Refused a connection to port ${String(port)}: it named no host, as TLS or plain HTTP would.`)
				return
			}
			decide(reading.name, port).then(
				(decision) => {
					if ('refused' in decision) {
						client.destroy()
						return
					}
					const upstream: Socket = connect({ host: decision.address, port })
					tunnels.add(upstream)
					upstream.on('close', () => tunnels.delete(upstream))
					upstream.on('error', () => {
						client.destroy()
					})
					client.on('close', () => upstream.destroy())
					upstream.on('connect', () => {
						upstream.write(received)
						upstream.pipe(client)
						client.pipe(upstream)
						client.resume()
					})
				},
				() => {
					client.destroy()
				},
			)
		}
		client.on('data', onData)
		read()
	}

	const onRequest = (request: IncomingMessage, response: ServerResponse) => {
		const url = URL.canParse(request.url ?? '') ? new URL(request.url ?? '') : undefined
		if (url?.protocol !== 'http:') {
			response
				.writeHead(400, { 'content-type': 'text/plain' })
				.end('Only CONNECT and plain HTTP requests in absolute form go through this proxy.\n')
			return
		}
		const port = url.port === '' ? httpPort : Number(url.port)
		decide(url.hostname, port).then(
			(decision) => {
				if ('refused' in decision) {
					response.writeHead(403, { 'content-type': 'text/plain' }).end(`${decision.refused}\n`)
					return
				}
				const upstream = httpRequest(
					{ host: decision.address, port, method: request.method, path: `${url.pathname}${url.search}`, headers: request.headers },
					(answer) => {
						response.writeHead(answer.statusCode ?? 502, answer.headers)
						answer.pipe(response)
					},
				)
				upstream.on('error', (error) => {
					if (!response.headersSent) response.writeHead(502, { 'content-type': 'text/plain' })
					response.end(`${messageOf(error)}\n`)
				})
				request.pipe(upstream)
			},
			(error: unknown) => {
				response.writeHead(502, { 'content-type': 'text/plain' }).end(`${messageOf(error)}\n`)
			},
		)
	}

	const serve = (): Server => createServer(onRequest).on('connect', onConnect)
	const unixServer = serve()
	const loopbackServer = serve()
	const socket = socketIn(options.folder)
	await removeSocket(socket)
	await listen(unixServer, (server) => server.listen(socket))
	await listen(loopbackServer, (server) => server.listen(0, loopback))
	const { port } = listeningAddress(loopbackServer)

	let closing: Promise<void> | undefined
	const close = () => {
		closing ??= (async () => {
			for (const tunnel of tunnels) tunnel.destroy()
			await Promise.all([unixServer, loopbackServer].map((server) => closeServer(server)))
			await removeSocket(socket)
		})()
		return closing
	}
	options.abortSignal.addEventListener('abort', () => void close(), { once: true })
	return { socket, address: `${loopback}:${String(port)}`, close }
}

/** The host and port of a `CONNECT` request's target, such as `deb.debian.org:443`. */
function parseAuthority(authority: string): { readonly host: string; readonly port: number } | undefined {
	if (!URL.canParse(`http://${authority}`)) return undefined
	const url = new URL(`http://${authority}`)
	if (url.port === '' || url.pathname !== '/' || url.username !== '') return undefined
	return { host: url.hostname.replace(/^\[(.*)\]$/, '$1'), port: Number(url.port) }
}

/**
 * Where the proxy's socket goes for `folder`. Windows has named pipes instead, named after the
 * folder, whose name is the system's own random one.
 */
function socketIn(folder: string): string {
	return process.platform === 'win32' ? `${windowsPipes}${path.basename(folder)}` : path.join(folder, socketName)
}

/** Removes a socket left behind. A named pipe goes away with its server. */
async function removeSocket(socket: string): Promise<void> {
	if (process.platform !== 'win32') await rm(socket, { force: true })
}

/** Starts `server` listening as `start` asks, and settles once it listens or fails to. */
function listen(server: Server, start: (server: Server) => void): Promise<void> {
	return new Promise((resolve, reject) => {
		server.once('error', reject)
		server.once('listening', () => {
			server.off('error', reject)
			resolve()
		})
		start(server)
	})
}

/** Where a TCP server listens, once it listens. */
function listeningAddress(server: Server): AddressInfo {
	const address = server.address()
	if (address === null || typeof address === 'string') throw new Error('The build proxy listens on no TCP port.')
	return address
}

/** Stops `server` and drops the connections it still has. */
function closeServer(server: Server): Promise<void> {
	return new Promise((resolve) => {
		server.close(() => {
			resolve()
		})
		server.closeAllConnections()
	})
}
