import { duration, sleep, type Duration } from '@mesh-flow/duration'
import { signInKey, type ConnectorSite, type Site } from '@mesh-flow/protocol'
import { loginCommand } from '@mesh-flow/gateway'
import { abortable } from '@mesh-flow/sandbox'
import type { LoadedConnector } from '../connectors/load-connectors.mts'
import { messageOf } from '../errors.mts'
import { EngineError } from './engine-error.mts'
import { fanOut } from '../fan-out.mts'
import { signInFailedLine, signInName, signInPromptMessage } from './sign-in-lines.mts'
import { shownSignInPrompt, type SignInState, type SignInTarget } from './sign-in-state.mts'

/**
 * The sign-ins runs and `mesh-flow login` wait for. There is one at a time per connector, or per
 * site of a connector with a session per site, whoever waits for it: every run that needs the AWS
 * session waits on the same device authorization.
 */
export interface SignIns {
	/**
	 * Whether `target` is one to sign in to: its connector signs in, and its site, if it names one,
	 * is one of the connector's own sites or one of `declared`, the sites the app declares, with
	 * the OAuth client to sign in with.
	 */
	readonly has: (target: SignInTarget, declared?: readonly ConnectorSite[]) => boolean
	/** Whether `connector` signs in to one site at a time, as one with sites of its own does, so a sign-in names its site. */
	readonly perSite: (connector: string) => boolean
	/**
	 * Waits until the user signed in to `target`: starts its sign-in, or joins the one under way.
	 * A try that fails, such as a code that ran out, is followed by another. Once nobody waits for
	 * it any more, the sign-in goes on for a while, until the code it showed runs out: a package
	 * manager that timed out tries again, and the user is still approving that code. A site to start
	 * a sign-in to has to be one {@link SignIns.has} takes, with the same `declared`; one under way
	 * is joined whatever `declared` holds.
	 */
	readonly waitFor: (target: SignInTarget, abortSignal: AbortSignal, declared?: readonly ConnectorSite[]) => Promise<void>
	/** The sign-ins under way. */
	readonly list: () => SignInState[]
	/**
	 * Calls `listener` with what a sign-in is to each time it starts, shows a new code, fails a try or
	 * ends, until `abortSignal` aborts. For views that follow the sign-ins.
	 */
	readonly onChange: (listener: (target: SignInTarget) => void, abortSignal: AbortSignal) => void
	/** Stops every sign-in, also those nobody waits for, such as when the engine shuts down. */
	readonly close: () => void
}

/** What {@link openSignIns} works on. */
export interface SignInsOptions {
	/** The connectors the engine loaded. Those with a `signIn` can be signed in to. */
	readonly connectors: readonly Pick<LoadedConnector, 'name' | 'signIn' | 'sites'>[]
	/** Where to say what happened, such as a failed try. Default: nowhere. */
	readonly log?: (message: string) => void
	/**
	 * How long to wait after each failed try before the next one, in turn; the last wait repeats.
	 * A try that got as far as a code starts over from the first, so a code that ran out is
	 * followed by a new one soon. Default: 10 seconds, doubling up to 5 minutes.
	 */
	readonly retryWaits?: readonly [Duration, ...Duration[]]
	/**
	 * How long a sign-in nobody waits for goes on, at least: longer while the code it showed is
	 * still good. Default: a minute.
	 */
	readonly idle?: Duration
}

/**
 * The error for a connector that doesn't sign in, or that the engine didn't load, or a site it
 * doesn't reach, or no site of a connector that signs in to one site at a time.
 */
export function noSignInError(target: SignInTarget, perSite = false): EngineError {
	if (target.site === undefined && perSite)
		return new EngineError(
			'invalid',
			`${target.connector} signs in to one site at a time: name it, \`${loginCommand(target.connector, '<site>')}\`.`,
		)
	if (target.site === undefined) return new EngineError('not-found', `There is no connector ${target.connector} that signs in.`)
	return new EngineError(
		'not-found',
		`There is no connector ${target.connector} that signs in to ${target.site}: a site has to be one the deployed app declares with a client ID to sign in with, or one of the connector's own sites.`,
	)
}

/**
 * How long to wait after failed sign-ins before the next try, unless told otherwise: longer each
 * time, up to 5 minutes, so a sign-in nobody approves doesn't ask the service every few seconds
 * for hours.
 */
const defaultRetryWaits = [
	duration.of('10s'),
	duration.of('20s'),
	duration.of('40s'),
	duration.of('80s'),
	duration.of('160s'),
	duration.of('5m'),
] as const

/** How long a sign-in nobody waits for goes on at least, unless told otherwise. */
const defaultIdle = duration.of('1m')

/** What a sign-in under way shows: where to sign in, or why the last try failed. */
interface Shown {
	prompt?: SignInState['prompt']
	error?: string
}

/** One sign-in, while anyone waits for it, or for a while after. */
interface SignIn {
	readonly target: SignInTarget
	readonly controller: AbortController
	/** Settles once the user signed in. */
	readonly settled: Promise<void>
	readonly shown: Shown
	/** How many wait for it now. At 0 it is stopped a while later. */
	waiters: number
	/** Stops the sign-in once nobody has waited for it for a while. */
	idle?: NodeJS.Timeout
}

/** The sign-ins of an engine's connectors. Nothing starts until something waits for one. */
export function openSignIns(options: SignInsOptions): SignIns {
	const log = options.log ?? (() => undefined)
	const retryWaits = options.retryWaits ?? defaultRetryWaits
	const idle = options.idle ?? defaultIdle
	const signInTo = new Map(options.connectors.flatMap(({ name, signIn }) => (signIn === undefined ? [] : [[name, signIn] as const])))
	const ownSites = new Map(options.connectors.map(({ name, sites }) => [name, sites ?? []] as const))

	/**
	 * The site `target` names, with its client ID, if it signs in: one of its connector's own, or of
	 * `declared`. A site of the connector's own goes by the connector, whatever the app declares.
	 */
	const siteOf = ({ connector, site: url }: SignInTarget, declared: readonly ConnectorSite[]): Site | undefined => {
		const own = (ownSites.get(connector) ?? []).find((site) => site.url === url)
		const listed = declared.find((site) => site.connector === connector && site.url === url)
		const found: Site | undefined =
			own ??
			(listed === undefined ? undefined : { url: listed.url, ...(listed.clientId === undefined ? {} : { clientId: listed.clientId }) })
		return found?.clientId === undefined ? undefined : found
	}
	const underWay = new Map<string, SignIn>()
	const signInChanges = fanOut<SignInTarget>()

	/** Drops `signIn` from those under way, with its idle timer. */
	const forget = (signIn: SignIn) => {
		clearTimeout(signIn.idle)
		const key = signInKey(signIn.target)
		if (underWay.get(key) !== signIn) return
		underWay.delete(key)
		signInChanges.announce(signIn.target)
	}

	const stop = (signIn: SignIn, reason: string) => {
		forget(signIn)
		signIn.controller.abort(new Error(reason))
	}

	const start = (target: SignInTarget, site: Site | undefined, signInOnce: NonNullable<LoadedConnector['signIn']>): SignIn => {
		const controller = new AbortController()
		const abortSignal = controller.signal
		const shown: Shown = {}
		const targetName = signInName(target)
		const tryUntilSignedIn = async () => {
			let failedTries = 0
			for (;;) {
				try {
					await signInOnce({
						show: (prompt) => {
							failedTries = 0
							delete shown.error
							shown.prompt = shownSignInPrompt(prompt)
							log(signInPromptMessage(targetName, shown.prompt))
							signInChanges.announce(target)
						},
						abortSignal,
						...(site === undefined ? {} : { site }),
					})
					log(`Signed in to ${targetName}.`)
					return
				} catch (error) {
					abortSignal.throwIfAborted()
					const message = messageOf(error)
					// The same failure again says nothing new.
					if (message !== shown.error) log(signInFailedLine(targetName, message))
					shown.error = message
					delete shown.prompt
					signInChanges.announce(target)
					await sleep(retryWaits[Math.min(failedTries, retryWaits.length - 1)] ?? retryWaits[0], abortSignal)
					failedTries++
				}
			}
		}
		const signIn: SignIn = { target, controller, settled: tryUntilSignedIn(), shown, waiters: 0 }
		signIn.settled.catch(() => undefined)
		const forgetThisSignIn = () => {
			forget(signIn)
		}
		void signIn.settled.then(forgetThisSignIn, forgetThisSignIn)
		underWay.set(signInKey(target), signIn)
		signInChanges.announce(target)
		return signIn
	}

	/** Whether `connector` has sites of its own, so it signs in to one of them, or to one the app declares, never to none. */
	const perSite = (connector: string) => (ownSites.get(connector) ?? []).length > 0

	return Object.freeze<SignIns>({
		has: (target, declared = []) =>
			signInTo.has(target.connector) && (target.site === undefined ? !perSite(target.connector) : siteOf(target, declared) !== undefined),
		perSite,
		waitFor: async (target, abortSignal, declared = []) => {
			const startSignIn = () => {
				const signInOnce = signInTo.get(target.connector)
				const site = target.site === undefined ? undefined : siteOf(target, declared)
				const siteNeeded = perSite(target.connector)
				if (signInOnce === undefined || (target.site === undefined ? siteNeeded : site === undefined))
					throw noSignInError(target, siteNeeded)
				return start(target, site, signInOnce)
			}
			abortSignal.throwIfAborted()
			// One under way was checked when it started, with the sites of the app that asked for it.
			const signIn = underWay.get(signInKey(target)) ?? startSignIn()
			clearTimeout(signIn.idle)
			signIn.waiters++
			try {
				await abortable(signIn.settled, abortSignal)
			} finally {
				signIn.waiters--
				if (signIn.waiters === 0 && underWay.get(signInKey(target)) === signIn) {
					const now = new Date()
					const idleUntil = idle.after(now)
					const codeUntil = signIn.shown.prompt === undefined ? now : new Date(signIn.shown.prompt.expiresAt)
					const stopAt = codeUntil > idleUntil ? codeUntil : idleUntil
					signIn.idle = setTimeout(() => {
						stop(signIn, `Nobody waits for the sign-in to ${signInName(target)} any more.`)
					}, duration.between(now, stopAt).to('ms'))
					signIn.idle.unref()
				}
			}
		},
		list: () => [...underWay.values()].map(({ target, shown }) => ({ ...target, ...shown })),
		onChange: signInChanges.onChange,
		close: () => {
			for (const signIn of underWay.values()) stop(signIn, 'The engine is shutting down.')
		},
	})
}
