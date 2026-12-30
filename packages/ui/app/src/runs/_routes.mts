import { route, token } from '@rooted/router/routes'

/** Every run, those that need someone on top. */
export const RunsRoute = route`/runs/`({
	async resolve({ create }) {
		const { RunsPage } = await import('./runs.mts')
		return create(RunsPage)
	},
})

/** One run: where it is, what it waits on, and its steps as bars. */
export const RunRoute = route`/${RunsRoute}/${token('id', String)}/`({
	async resolve({ create, tokens }) {
		const { RunPage } = await import('./run.mts')
		return create(RunPage, {
			id: tokens.id,
		})
	},
})

/** One run's log: what the engine and the run's host tools did, and what its runtime wrote, refreshed while it's open. */
export const RunLogRoute = route`/${RunsRoute}/${token('id', String)}/log/`({
	async resolve({ create, tokens }) {
		const { RunLogPage } = await import('./run-log.mts')
		return create(RunLogPage, {
			id: tokens.id,
		})
	},
})
