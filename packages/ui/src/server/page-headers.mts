import type { MiddlewareHandler } from 'hono'
import { importMapSource } from './import-map.mts'

/**
 * What the page may load: only its own scripts, styles and data, in no frame. A run's events are
 * written in the sandbox and can carry prompt-injected text; the page shows them as text, and this
 * keeps a slip from running a script that could use the UI's cookie. The one inline script it runs is
 * its import map, by its hash. Inline styles stay allowed: they can't run code.
 */
function contentSecurityPolicy(allowedImportMap: string | undefined): string {
	return [
		"default-src 'self'",
		["script-src 'self'", allowedImportMap].filter((source) => source !== undefined).join(' '),
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data:",
		"connect-src 'self'",
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'self'",
		"frame-ancestors 'none'",
	].join('; ')
}

/**
 * Sends the {@link contentSecurityPolicy} with every answer, and tells the browser not to guess
 * content types. The page's answer allows the import map of the page in `assets`, read each time,
 * since a build under a running UI brings another.
 */
export function pageHeaders(assets: string): MiddlewareHandler {
	return async (context, next) => {
		await next()
		// Without the import map first, so an answer has both headers whatever goes wrong with reading it.
		context.header('x-content-type-options', 'nosniff')
		context.header('content-security-policy', contentSecurityPolicy(undefined))
		const isPage = context.res.headers.get('content-type')?.startsWith('text/html') === true
		if (!isPage) return
		const allowedImportMap = await importMapSource(assets, context.req.raw.signal)
		context.header('content-security-policy', contentSecurityPolicy(allowedImportMap))
	}
}
