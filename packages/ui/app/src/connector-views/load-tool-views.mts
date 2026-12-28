import { connectorUi, type ConnectorUi } from '@mesh-flow/ui/connector'
import { z } from 'zod'
import { read } from '../_shared/api.mts'
import { pageLifetime } from '../_shared/page-lifetime.mts'
import { byTool, noToolViews, warnOfViews, type LoadedViews, type ToolViews } from './tool-views.mts'

/** A connector's views as the server offers them: `OfferedViews` in `src/server/connector-views.mts`. */
const OfferedViews = z.union([z.object({ package: z.string(), url: z.string() }), z.object({ package: z.string(), problem: z.string() })])

/** The views that loaded, and whether another try may bring more. */
interface Loaded {
	readonly views: ToolViews
	readonly isComplete: boolean
}

/** The views of one connector, or `undefined` when its module didn't load. */
async function loadModule(offered: { readonly package: string; readonly url: string }): Promise<LoadedViews | undefined> {
	try {
		const { ui } = z.object({ ui: z.custom<ConnectorUi>() }).parse(await import(/* @vite-ignore */ offered.url))
		return { package: offered.package, ui: connectorUi(ui) }
	} catch (error) {
		warnOfViews(offered.package, String(error))
		return undefined
	}
}

/** The CSS the page has: a view that loads again doesn't add its own twice. */
const addedStyles = new Set<string>()

/** Adds the CSS of each view to the page. */
function addStyles(views: ToolViews): void {
	for (const { styles } of views.values()) {
		if (addedStyles.has(styles)) continue
		addedStyles.add(styles)
		const style = document.createElement('style')
		style.textContent = styles
		document.head.append(style)
	}
}

async function load(): Promise<Loaded> {
	// The page keeps what it loaded, so leaving the run page that asked first doesn't stop it.
	const answer = await read('/connector-ui', z.array(OfferedViews), pageLifetime)
	if (!answer.ok) {
		console.warn(`The run view shows only generic bars. ${answer.error}`)
		return { views: noToolViews, isComplete: false }
	}
	const modules = answer.value.flatMap((offered) => {
		if ('url' in offered) return [offered]
		warnOfViews(offered.package, offered.problem)
		return []
	})
	const loaded = (await Promise.all(modules.map(loadModule))).filter((views) => views !== undefined)
	const views = byTool(loaded)
	addStyles(views)
	return { views, isComplete: loaded.length === modules.length }
}

let loading: Promise<Loaded> | undefined

/**
 * The views the installed connectors ship, loaded once per page, when the first run is opened. When
 * some didn't load, such as while the UI restarts, the next run that's opened tries again.
 */
export async function toolViews(): Promise<ToolViews> {
	const current = (loading ??= load())
	const { views, isComplete } = await current
	if (!isComplete && loading === current) loading = undefined
	return views
}
