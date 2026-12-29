import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { CheckDestination, CheckHost } from './build-destination.mts'
import type { ProxyContext } from './proxy-context.mts'
import { destinationDecider } from './proxy-decision.mts'
import { forwardRequest } from './proxy-forward.mts'
import { tunnel } from './proxy-tunnel.mts'

/** How {@link startBuildProxy} decides what a build may reach, where it logs that, and what stops it. */
export interface BuildProxyOptions {
	/** Whether a build step may reach a host by its name, asked before the name is looked up. */
	readonly checkHost: CheckHost
	/** Whether a build step may reach a destination, once its name is looked up. */
	readonly checkDestination: CheckDestination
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
	/** Stops listening, drops every connection, and removes its socket's folder. */
	readonly close: () => Promise<void>
	/** What it refused so far, as it logged it, in order: what a failed build may have needed. */
	readonly refusals: () => readonly string[]
}

/** What the proxy's folder is called, before its random part. */
export const folderPrefix = 'mesh-flow-build-proxy-'

/** The name of the proxy's socket in its folder. */
const socketName = 'proxy.sock'

/** Where Windows keeps named pipes. */
const windowsPipes = '\\\\.\\pipe\\'

/** Where the proxy listens for a backend's own outbound proxying: loopback only. */
const loopback = '127.0.0.1'

/**
 * Starts the proxy every build step reaches the network through: on gVisor as `HTTP_PROXY` and
 * `HTTPS_PROXY`, on microsandbox for every connection. It takes `CONNECT` tunnels for HTTPS and any
 * other TCP, and plain HTTP requests in absolute form. It resolves each host itself and asks the
 * check before it connects, so a build reaches only what the check allows, by the addresses it
 * checked. Its socket goes in a folder of its own, right in the system's temporary folder, since a
 * Unix socket's path has to be short.
 */
export async function startBuildProxy(options: BuildProxyOptions): Promise<BuildProxy> {
	options.abortSignal.throwIfAborted()
	const closeAbortController = new AbortController()
	const refusals: string[] = []
	const refuse = (line: string) => {
		refusals.push(line)
		options.log(line)
	}
	// The check hears the proxy close too, not only the caller's abort.
	const decide = destinationDecider({
		...options,
		refuse,
		abortSignal: AbortSignal.any([options.abortSignal, closeAbortController.signal]),
	})
	const context: ProxyContext = { decide, refuse, closeAbortSignal: closeAbortController.signal }
	const createProxyServer = (): Server =>
		createServer((request, response) => {
			forwardRequest(request, response, context)
		}).on('connect', (request, client, head) => {
			tunnel(request, client, head, context)
		})
	const socketServer = createProxyServer()
	const loopbackServer = createProxyServer()
	const folder = await mkdtemp(path.join(tmpdir(), folderPrefix))
	const socket = socketIn(folder)

	let closing: Promise<void> | undefined
	const close = () => {
		closing ??= (async () => {
			options.abortSignal.removeEventListener('abort', onAbort)
			closeAbortController.abort()
			await Promise.all([socketServer, loopbackServer].map((server) => closeServer(server)))
			await rm(folder, { recursive: true, force: true })
		})()
		return closing
	}
	const onAbort = () => void close()
	try {
		await listen(socketServer, (server) => server.listen(socket))
		await listen(loopbackServer, (server) => server.listen(0, loopback))
	} catch (error) {
		await close()
		throw error
	}
	options.abortSignal.addEventListener('abort', onAbort, { once: true })
	// An abort while it started never fired the listener.
	if (options.abortSignal.aborted) await close()
	options.abortSignal.throwIfAborted()
	return { socket, address: `${loopback}:${String(listeningAddress(loopbackServer).port)}`, close, refusals: () => [...refusals] }
}

/**
 * Where the proxy's socket goes for `folder`. Windows has named pipes instead, named after the
 * folder, whose name is the system's own random one.
 */
function socketIn(folder: string): string {
	return process.platform === 'win32' ? `${windowsPipes}${path.basename(folder)}` : path.join(folder, socketName)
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
