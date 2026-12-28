import { existsSync } from 'node:fs'
import path from 'node:path'
import { serveStatic } from '@hono/node-server/serve-static'
import { ControlError, EngineError, engineAnswers, engineErrorStatus, type ConnectorSettings, type ControlClient } from '@mesh-flow/engine'
import type { GatewayHome } from '@mesh-flow/gateway'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { connectorViewsPath, type ConnectorViews } from './connector-views.mts'
import { pageHeaders } from './page-headers.mts'
import { runsApi } from './runs-api.mts'
import { settingsApi } from './settings-api.mts'
import { uiAccess } from './ui-access.mts'

/** What the UI's app serves from. */
export interface UiAppOptions {
	/** The built page: `index.html` and its assets. */
	readonly assets: string
	readonly token: string
	/** What the access cookie holds: see {@link uiAccess}. */
	readonly session: string
	/** The address it listens on, such as `127.0.0.1:4800`, which every request's `Host` has to name. */
	readonly host: string
	/** The engine's control socket. */
	readonly socketPath: string
	readonly client: ControlClient
	readonly gatewayHome: (abortSignal: AbortSignal) => Promise<GatewayHome>
	readonly connectors: ConnectorSettings
	readonly views: ConnectorViews
	/** What allows the page's import map: see {@link pageHeaders}. */
	readonly importMapSource: string | undefined
}

/**
 * The UI as one Hono app: access first, then `/api/engine` (runs, the app and sign-ins, from the
 * running engine), `/api/settings` (on the home's files), the views connectors ship and the page itself,
 * with every other path answered by `index.html` so the page's own router picks it up. `serveUiFrom` checks
 * that `assets` holds a built page first ({@link assertBuilt}).
 */
export function uiApp(options: UiAppOptions): Hono {
	const app = new Hono()
	app.use(pageHeaders(options.importMapSource))
	app.use(uiAccess({ token: options.token, session: options.session, host: options.host }))
	app.get('/api/engine/status', async (context) => context.json({ running: await engineAnswers(options.socketPath) }))
	app.route('/api/engine', runsApi(options.client))
	app.route('/api/settings', settingsApi(options))
	app.get('/api/connector-ui', async (context) => context.json(await options.views.list(context.req.raw.signal)))
	app.all('/api/*', (context) => context.json({ error: `There is no ${context.req.method} ${context.req.path}.` }, 404))
	app.get(`${connectorViewsPath}/:scope/:name/ui.mjs`, async (context) => {
		const { scope, name } = context.req.param()
		const module = await options.views.module(`${scope}/${name}`, context.req.raw.signal)
		if (module === undefined) return context.notFound()
		// The address stays the same when the connector is updated.
		return context.body(module, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' })
	})
	app.all(`${connectorViewsPath}/*`, (context) => context.notFound())
	app.use(serveStatic({ root: options.assets }))
	app.get('*', serveStatic({ root: options.assets, path: 'index.html' }))
	app.onError((error, context) => {
		if (error instanceof ControlError)
			return context.json({ error: error.message }, error.status === undefined ? 503 : toStatus(error.status))
		if (error instanceof EngineError) return context.json({ error: error.message }, engineErrorStatus[error.code])
		if (error instanceof HTTPException) return error.getResponse()
		return context.json({ error: error.message }, 500)
	})
	return app
}

/** An engine's answer as this API's: the same status, when it is one Hono can send with a body. */
function toStatus(status: number): ContentfulStatusCode {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the engine answered with it, so it's an HTTP status
	return status >= 400 && status < 600 ? (status as ContentfulStatusCode) : 502
}

/** Throws when `assets` has no built page, before anything is served. */
export function assertBuilt(assets: string): void {
	const index = path.join(assets, 'index.html')
	if (!existsSync(index)) throw new Error(`The UI isn't built: there is no ${index}. Build it with \`pnpm --filter @mesh-flow/ui build\`.`)
}
