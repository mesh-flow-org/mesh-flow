import type { UiSettings } from '@mesh-flow/protocol'
import type { Command } from 'commander'
import { importServeUi } from '../ui/ui-host.mts'

/**
 * The port the UI tries first when neither `--port` nor the app's config says, so its address
 * stays the same between starts. When it's taken, the UI moves on to the next free one.
 */
export const defaultUiPort = 4800

/** Where the UI listens: what the command line says, else what the app's config says, else port 4800 and then the next free one. */
export function uiListening(given: UiSettings, configured: UiSettings): { readonly port: number; readonly strictPort: boolean } {
	return {
		port: given.port ?? configured.port ?? defaultUiPort,
		strictPort: given.strictPort ?? configured.strictPort ?? false,
	}
}

/** What `mesh-flow ui` needs from the CLI. */
export interface UiCommandOptions {
	readonly settings: () => { readonly home: string; readonly keychain: boolean }
	/** The `ui` of the deployed app's config: empty when no engine runs or no app is deployed. */
	readonly configured: (abortSignal: AbortSignal) => Promise<UiSettings>
	readonly parsePort: (value: string) => number
}

/**
 * `mesh-flow ui`: serves the UI on 127.0.0.1 from `@mesh-flow/ui`, installed where `mesh-flow`
 * runs, and prints its address, so you open it in the browser you choose. Ctrl+C stops it.
 */
export function addUiCommand(program: Command, { settings, configured, parsePort }: UiCommandOptions): void {
	program
		.command('ui')
		.description('Serves the UI on 127.0.0.1 and prints its address. Needs @mesh-flow/ui installed here. Ctrl+C stops it.')
		.option('--port <port>', "the port it tries first, then the next free one (default: the app's `ui.port`, or 4800)", parsePort)
		.option('--strict-port', 'fails when the port is taken, rather than move on to the next free one')
		.action(async (options: UiSettings) => {
			const serveUi = await importServeUi(process.cwd())
			const stopping = new AbortController()
			process.once('SIGINT', () => {
				stopping.abort(new Error('Stopped.'))
			})
			const listening = uiListening(options, await configured(stopping.signal))
			const served = await serveUi({ ...settings(), ...listening, abortSignal: stopping.signal })
			console.error(`The UI is on ${served.url}`)
			await served.closed
		})
}
