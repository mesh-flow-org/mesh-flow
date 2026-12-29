import type { ConnectorUi, ToolView } from '@mesh-flow/ui/connector'

/** The views of the installed connectors, by the name of the tool whose calls they show. */
export type ToolViews = ReadonlyMap<string, ToolView>

/** Before the views are loaded, and when there are none. */
export const noToolViews: ToolViews = new Map()

/** A connector's views, once its module is imported. */
export interface LoadedViews {
	readonly package: string
	readonly ui: ConnectorUi
}

/** Says why a connector's calls show as generic bars. Nobody has to act on it, so it's not on the page. */
export function warnOfViews(connector: string, problem: string): void {
	console.warn(`The run view shows ${connector}'s calls as generic bars. ${problem}`)
}

/** The views by tool. A tool that two connectors have a view for gets neither: which one is right can't be told. */
export function byTool(loaded: readonly LoadedViews[]): ToolViews {
	const claims = Map.groupBy(
		loaded.flatMap(({ package: from, ui }) => Object.entries(ui).map(([tool, view]) => ({ from, tool, view }))),
		({ tool }) => tool,
	)
	const views = new Map<string, ToolView>()
	for (const [tool, claimed] of claims) {
		const [only] = claimed
		if (only !== undefined && claimed.length === 1) views.set(tool, only.view)
		else for (const { from } of claimed) warnOfViews(from, `Another connector has a view for ${tool} too.`)
	}
	return views
}
