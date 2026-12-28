import { createServer, type Server } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getRequestListener } from '@hono/node-server'
import {
	connectorSettingsFileName,
	controlClient,
	controlSocketPath,
	openConnectorSettings,
	openEngineGatewayHome,
	type ServedUi,
	type ServeUi,
	type ServeUiOptions,
} from '@mesh-flow/engine'
import { keyFile } from '@mesh-flow/gateway'
import { connectorViews } from './connector-views.mts'
import { importMapSource } from './import-map.mts'
import { newSecret } from './ui-access.mts'
import { assertBuilt, uiApp } from './ui-app.mts'

/** The file in the engine's home that holds the session of the UI's access cookie. */
export const uiSessionFileName = 'ui-session.key'

/** The address the UI listens on: this machine only. */
const loopback = '127.0.0.1'

/** The built page, in this package's `dist/app`: found from its package.json, so it's the same from the sources and from `dist`. */
export const defaultAssets = path.join(path.dirname(fileURLToPath(import.meta.resolve('@mesh-flow/ui/package.json'))), 'dist', 'app')

/**
 * Serves the UI for an engine's home on 127.0.0.1, as `mesh-flow ui` does: the page, and its API
 * over the engine's control socket and the home's settings. It listens on `port`, or the next free
 * one when that's taken, unless `strictPort` is set. The address it gives has the token that lets
 * one browser in; that browser stays let in when the UI starts again on the same port, since the
 * session its cookie holds is kept in the home. Aborting `abortSignal` closes it, even with
 * requests still open.
 *
 * @example
 * ```ts
 * import { serveUi } from '@mesh-flow/ui/server'
 *
 * const stopping = new AbortController()
 * const served = await serveUi({
 * 	home: '/home/me/.local/share/mesh-flow',
 * 	keychain: true,
 * 	port: 0,
 * 	abortSignal: stopping.signal,
 * })
 * console.log(served.url)
 * ```
 */
export const serveUi: ServeUi = async (options) => serveUiFrom(defaultAssets, options)

/** What {@link serveUiFrom} takes besides what `serveUi` does. */
export interface ServeUiFromOptions extends ServeUiOptions {
	/** The directory the connectors are installed in. Default: where this process runs, as for the engine. */
	readonly connectorsFrom?: string
}

/** {@link serveUi} with the page from `assets`, such as a test's. */
export async function serveUiFrom(assets: string, options: ServeUiFromOptions): Promise<ServedUi> {
	const { home, keychain, port, strictPort = false, connectorsFrom = process.cwd(), abortSignal } = options
	abortSignal.throwIfAborted()
	assertBuilt(assets)
	const socketPath = controlSocketPath(home)
	const token = newSecret()
	const session = (await keyFile(path.join(home, uiSessionFileName)).read(abortSignal)).toString('base64url')
	const allowedImportMap = await importMapSource(assets, abortSignal)
	const connectors = openConnectorSettings(path.join(home, connectorSettingsFileName))
	let listener: ReturnType<typeof getRequestListener> | undefined
	const server = createServer((request, response) => {
		if (listener === undefined) response.writeHead(503).end()
		else void listener(request, response)
	})
	const address = await listenFrom(server, port, strictPort)
	const app = uiApp({
		assets,
		token,
		session,
		host: address,
		socketPath,
		client: controlClient(socketPath),
		gatewayHome: (gatewayAbortSignal) => openEngineGatewayHome(home, gatewayAbortSignal, { keychain }),
		connectors,
		views: connectorViews({ connectors, from: connectorsFrom, assets }),
		importMapSource: allowedImportMap,
	})
	listener = getRequestListener(app.fetch)
	const closed = new Promise<void>((resolve) => {
		const close = () => {
			server.close(() => {
				resolve()
			})
			server.closeAllConnections()
		}
		if (abortSignal.aborted) close()
		else abortSignal.addEventListener('abort', close, { once: true })
	})
	const url = `http://${address}/?token=${token}`
	return { url, closed }
}

/** The highest TCP port there is. */
const lastPort = 65_535

/**
 * Listens on `port` of the loopback address, or the next free one after it when it's taken and
 * `strictPort` allows that, and resolves to `host:port`.
 */
async function listenFrom(server: Server, port: number, strictPort: boolean): Promise<string> {
	for (let tried = port; ; tried += 1) {
		const listened = await listen(server, tried)
		if (typeof listened === 'string') return listened
		if (strictPort || tried === lastPort) throw new Error(`Port ${String(tried)} on ${loopback} is taken.`, { cause: listened.taken })
	}
}

/** Listening failed because another server has the port. */
interface PortTaken {
	readonly taken: Error
}

/** Listens on `port` of the loopback address, and resolves to `host:port`, or to the error when the port is taken. */
function listen(server: Server, port: number): Promise<string | PortTaken> {
	return new Promise((resolve, reject) => {
		const failed = (error: NodeJS.ErrnoException) => {
			if (error.code === 'EADDRINUSE') resolve({ taken: error })
			else reject(error)
		}
		server.once('error', failed)
		server.listen(port, loopback, () => {
			server.off('error', failed)
			const bound = server.address()
			if (bound === null || typeof bound === 'string') reject(new Error('The UI server has no TCP address.'))
			else resolve(`${loopback}:${String(bound.port)}`)
		})
	})
}
