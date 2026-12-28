import { connectorUi, type ConnectorUi } from '@mesh-flow/ui/connector'
import { z } from 'zod'
import { read } from '../_shared/api.mts'
import { byTool, noToolViews, warnOfViews, type LoadedViews, type ToolViews } from './tool-views.mts'

/** A connector's views as the server offers them: `OfferedViews` in `src/server/connector-views.mts`. */
const OfferedViews = z.union([z.object({ package: z.string(), url: z.string() }), z.object({ package: z.string(), problem: z.string() })])
type OfferedViews = z.infer<typeof OfferedViews>

async function load(offered: OfferedViews): Promise<LoadedViews[]> {
	if ('problem' in offered) {
		warnOfViews(offered.package, offered.problem)
		return []
	}
	try {
		const { ui } = z.object({ ui: z.custom<ConnectorUi>() }).parse(await import(/* @vite-ignore */ offered.url))
		return [{ package: offered.package, ui: connectorUi(ui) }]
	} catch (error) {
		warnOfViews(offered.package, String(error))
		return []
	}
}

/** Adds the CSS of each view to the page. */
function addStyles(views: ToolViews): void {
	for (const styles of new Set([...views.values()].map((view) => view.styles))) {
		const style = document.createElement('style')
		style.textContent = styles
		document.head.append(style)
	}
}

async function loadToolViews(): Promise<ToolViews> {
	// The page keeps what it loaded, so leaving the run page that asked first doesn't stop it.
	const offered = await read('/connector-ui', z.array(OfferedViews), new AbortController().signal)
	if (!offered.ok) {
		console.warn(`The run view shows only generic bars. ${offered.error}`)
		return noToolViews
	}
	const views = byTool((await Promise.all(offered.value.map(load))).flat())
	addStyles(views)
	return views
}

let loading: Promise<ToolViews> | undefined

/** The views the installed connectors ship, loaded once per page, when the first run is opened. */
export function toolViews(): Promise<ToolViews> {
	loading ??= loadToolViews()
	return loading
}
