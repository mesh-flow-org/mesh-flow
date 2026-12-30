import { setTimeout as delay } from 'node:timers/promises'
import { duration } from '@mesh-flow/duration'
import type { CredentialStore } from '@mesh-flow/gateway'
import { SiteUrl } from '@mesh-flow/protocol'
import type { Command } from 'commander'
import type { LoadedConnector } from '../connectors/load-connectors.mts'
import { ControlError, type ControlClient } from '../control/control-client.mts'
import { signInFailedLine, signInPromptMessage } from '../engine/sign-in-lines.mts'
import { shownSignInPrompt, type SignInTarget } from '../engine/sign-in-state.mts'
import { signInName } from '../engine/sign-ins.mts'

/** How long `mesh-flow login` waits for the approval: longer than a device code lasts. */
const loginTimeout = duration.of('15m')

/** How often `mesh-flow login` looks for the code of the engine's sign-in. */
const lookForPromptEvery = duration.of('500ms')

/** What `mesh-flow login` uses of the engine: its sign-ins come first, so the runs that wait for one go on. */
export type EngineSignIns = Pick<ControlClient, 'signIns' | 'waitForSignIn'>

/** What `mesh-flow login` needs from the rest of the command line. */
export interface LoginCommandOptions {
	/** The gateway's credentials, for signing in on its own when no engine serves. */
	readonly credentials: (abortSignal: AbortSignal) => Promise<CredentialStore>
	/** The connectors the user added, loaded from where the command runs, with those credentials. */
	readonly connectors: (credentials: CredentialStore, abortSignal: AbortSignal) => Promise<readonly LoadedConnector[]>
	/**
	 * A client for the engine serving this home. When none serves, its calls throw a `ControlError`
	 * without a status, and the command signs in on its own.
	 */
	readonly engine: () => EngineSignIns
	/** Where the prompt and progress go. Default: stderr. */
	readonly log?: (line: string) => void
}

/**
 * `mesh-flow login <connector> [site]`: signs in to the service of a connector the user added, such
 * as `aws`, or to one site of a connector with a session per site, such as one GitLab, and keeps the
 * session in the gateway's credential store, so runs don't have to ask. When an
 * engine serves, it joins the engine's sign-in, so runs waiting for one share its code and go on.
 * Waits until the user approves in the browser; Ctrl+C stops waiting.
 */
export function addLoginCommand(program: Command, options: LoginCommandOptions): void {
	const log =
		options.log ??
		((line: string) => {
			console.error(line)
		})
	program
		.command('login')
		.description("Signs in to a connector's service, such as aws, and keeps the session on this machine.")
		.argument('<connector>', 'the connector, by name, such as aws')
		.argument('[site]', 'for a connector with a session per site, which one, such as https://gitlab.example.com')
		.action(async (connector: string, site: string | undefined) => {
			const target: SignInTarget = { connector, ...(site === undefined ? {} : { site: siteOf(site) }) }
			const what = signInName(target)
			const stop = new AbortController()
			const interrupt = () => {
				stop.abort(new Error('Stopped waiting for the sign-in.'))
			}
			process.once('SIGINT', interrupt)
			try {
				const abortSignal = AbortSignal.any([stop.signal, loginTimeout.toAbortSignal()])
				const joined = await signInThroughEngine(options.engine(), target, log, abortSignal)
				if (!joined) await signInHere(options, target, log, abortSignal)
				log(`Signed in to ${what}.`)
			} finally {
				process.off('SIGINT', interrupt)
			}
		})
}

/** What the race in {@link signInThroughEngine} settles with when the engine's sign-in hasn't. */
const notYet = Symbol('not yet')

/** The status the engine answers with when it has no connector of that name that signs in. */
const notFoundStatus = 404

/**
 * Joins the sign-in of the engine that serves, showing its code, and why a try failed. Resolves
 * `false` when no engine serves, or the one that serves didn't load the connector, so the command
 * signs in on its own: the session goes to the same store, which the engine reads on every call.
 */
async function signInThroughEngine(
	engine: EngineSignIns,
	target: SignInTarget,
	log: (line: string) => void,
	abortSignal: AbortSignal,
): Promise<boolean> {
	const what = signInName(target)
	try {
		await engine.signIns(abortSignal)
	} catch (error) {
		if (error instanceof ControlError && error.status === undefined) return false
		throw error
	}
	const signedIn = engine.waitForSignIn(target, abortSignal).then(
		() => true,
		(error: unknown) => {
			if (!(error instanceof ControlError) || error.status !== notFoundStatus) throw error
			log(
				`The engine that serves doesn't sign in to ${what}; signing in here. Restart it to load the connector, or deploy the app that declares the site.`,
			)
			return false
		},
	)
	// Raced below; a failure to look for the code first mustn't leave it unhandled.
	signedIn.catch(() => undefined)
	let shownCode: string | undefined
	let shownError: string | undefined
	for (;;) {
		const looked = delay<typeof notYet>(lookForPromptEvery.to('ms'), notYet, { signal: abortSignal })
		looked.catch(() => undefined)
		const settled = await Promise.race([signedIn, looked])
		if (settled !== notYet) return settled
		const signIn = (await engine.signIns(abortSignal)).find(
			(candidate) => candidate.connector === target.connector && candidate.site === target.site,
		)
		const prompt = signIn?.prompt
		if (prompt !== undefined && prompt.code !== shownCode) {
			shownCode = prompt.code
			log(signInPromptMessage(what, prompt))
		}
		if (signIn?.error !== undefined && signIn.error !== shownError) log(signInFailedLine(what, signIn.error))
		shownError = signIn?.error
	}
}

/** Signs in with the connector's own sign-in, in this process, when no engine serves. */
async function signInHere(
	options: LoginCommandOptions,
	target: SignInTarget,
	log: (line: string) => void,
	abortSignal: AbortSignal,
): Promise<void> {
	const name = target.connector
	const credentials = await options.credentials(abortSignal)
	const connectors = await options.connectors(credentials, abortSignal)
	const connector = connectors.find((candidate) => candidate.name === name)
	if (connector === undefined) {
		const known = connectors.map((candidate) => candidate.name).join(', ') || 'none'
		throw new Error(`There is no connector ${name}. Added connectors: ${known}. Add one with \`mesh-flow connector add\`.`)
	}
	if (connector.signIn === undefined) throw new Error(`Connector ${name} has nothing to sign in to.`)
	// Only the engine knows the sites the deployed app declares, with their client IDs.
	const site = target.site === undefined ? undefined : connector.sites?.find(({ url }) => url === target.site)
	if (target.site !== undefined && site?.clientId === undefined)
		throw new Error(
			`Connector ${name} signs in to ${target.site} only through the engine, which knows the app that declares it: start it with \`mesh-flow serve\` or \`mesh-flow dev\`, and try again.`,
		)
	await connector.signIn({
		show: (prompt) => {
			log(signInPromptMessage(signInName(target), shownSignInPrompt(prompt)))
		},
		abortSignal,
		...(site === undefined ? {} : { site }),
	})
}

/** The site the user typed, as connectors and the engine name it, or why it isn't one. */
function siteOf(typed: string): string {
	const parsed = SiteUrl.safeParse(typed)
	if (!parsed.success) throw new Error(`${typed} isn't a site: give its address, such as https://gitlab.example.com.`)
	return parsed.data
}
