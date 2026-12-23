import type { Command } from 'commander'
import { importServeUi } from '../ui/ui-host.mts'

/**
 * The port `mesh-flow ui` tries first when `--port` doesn't say, so its address stays the same
 * between starts. When it's taken, the UI moves on to the next free one.
 */
export const defaultUiPort = 4800

/**
 * `mesh-flow ui`: serves the UI on 127.0.0.1 from `@mesh-flow/ui`, installed where `mesh-flow`
 * runs, and prints its address, so you open it in the browser you choose. Ctrl+C stops it.
 */
export function addUiCommand(
	program: Command,
	settings: () => { readonly home: string; readonly keychain: boolean },
	parsePort: (value: string) => number,
): void {
	program
		.command('ui')
		.description('Serves the UI on 127.0.0.1 and prints its address. Needs @mesh-flow/ui installed here. Ctrl+C stops it.')
		.option('--port <port>', 'the port it tries first, then the next free one (0: any free one)', parsePort, defaultUiPort)
		.option('--strict-port', 'fails when the port is taken, rather than move on to the next free one')
		.action(async (options: { port: number; strictPort?: boolean }) => {
			const serveUi = await importServeUi(process.cwd())
			const stopping = new AbortController()
			process.once('SIGINT', () => {
				stopping.abort(new Error('Stopped.'))
			})
			const served = await serveUi({ ...settings(), ...options, abortSignal: stopping.signal })
			console.error(`The UI is on ${served.url}`)
			await served.closed
		})
}
