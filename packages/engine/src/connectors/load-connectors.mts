/**
 * Loads the host half of every connector the user added (`mesh-flow connector add <package>`).
 *
 * A connector is a package that gives workflows one outside system, such as GitHub. Its sandbox
 * half is what a workflow imports: functions, agent tools and webhook triggers that need no
 * credential. Its host half, the package's `host` entry point, holds the host tools behind them:
 * the ones that do the API calls and git pushes with the credential, which only the host has.
 * The engine gives each run the host tools its app lists, and the sandbox half reaches them
 * over the gateway.
 *
 * @module
 */
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
	connectorCredentials,
	signInOf,
	type ConnectorHost,
	type ConnectorSession,
	type ConnectorSignIn,
	type ConnectorSignInContext,
	type CredentialStore,
	type HostTool,
	type MissingSetting,
	type MissingSettingsOptions,
	type ResolveRegistryTarget,
} from '@mesh-flow/gateway'
import { ConnectorName, SiteUrl } from '@mesh-flow/protocol'
import { resolve } from 'import-meta-resolve'
import { z } from 'zod'
import { messageOf } from '../errors.mts'
import { fanOut } from '../fan-out.mts'
import { checkedMissingSettings } from './checked-missing-settings.mts'
import type { ConnectorSetting } from './connector-settings.mts'

/** The subpath of a connector package that exports its host half. */
export const hostEntry = 'host'

/** What a connector's host entry point has to export. */
const HostModule = z.object({
	connector: z.object({
		name: ConnectorName,
		tools: z.custom<ConnectorHost['tools']>((value) => typeof value === 'function'),
		signIn: z.custom<ConnectorSignIn>((value) => typeof value === 'function').optional(),
		session: z.custom<NonNullable<ConnectorHost['session']>>((value) => typeof value === 'function').optional(),
		sites: z.array(SiteUrl).readonly().optional(),
		registries: z.custom<NonNullable<ConnectorHost['registries']>>((value) => typeof value === 'function').optional(),
		missingSettings: z.custom<NonNullable<ConnectorHost['missingSettings']>>((value) => typeof value === 'function').optional(),
	}),
})

/** What a loaded connector's sign-in takes: it has the connector's own credentials already. */
export type SignInContext = Omit<ConnectorSignInContext, 'credentials'>

/** A connector the engine loaded: where it came from, the host tools it brought, and how to sign in to its service. */
export interface LoadedConnector {
	readonly package: string
	readonly name: string
	readonly tools: readonly HostTool[]
	/** Signs the user in, for `mesh-flow login <name>` and runs that wait for it, when the connector's service has sessions. */
	readonly signIn?: (context: SignInContext) => Promise<void>
	/** Whether the user is signed in to the connector's service now, or to its `site`, when the connector can tell. */
	readonly session?: (abortSignal: AbortSignal, site?: string) => Promise<ConnectorSession>
	/** The sites the connector reaches whether an app declares them or not, such as gitlab.com for GitLab. */
	readonly sites?: readonly string[]
	/**
	 * Calls `listener` each time the connector's session may have changed, until `abortSignal`
	 * aborts: a sign-in finished, or one of its tools or registries found the session over and asked
	 * for a sign-in. Only for a connector with a sign-in.
	 */
	readonly onSessionChange?: (listener: () => void, abortSignal: AbortSignal) => void
	/** How the gateway reaches the connector's package registries, when it has any. */
	readonly registries?: ResolveRegistryTarget
	/**
	 * The settings the connector still needs for an app that reaches `sites` of it, the URLs its code
	 * declares: each a line that says how to set it, and what sets it.
	 */
	readonly missingSettings?: (sites: readonly string[], abortSignal: AbortSignal) => Promise<MissingSetting[]>
}

/** What `loadConnectors` takes. */
export interface LoadConnectorsOptions {
	readonly connectors: readonly ConnectorSetting[]
	/** The directory the packages are resolved from, as `node` would from a file in it. */
	readonly from: string
	/** Where connectors keep what they hold between calls: each gets a folder of its own in it. */
	readonly directory: string
	/** The gateway's credentials. Each connector gets the ones named after it, `<connector>/...`, to write too. */
	readonly credentials: CredentialStore
}

/**
 * Loads the host halves of the connector packages the user added: each package's `host` entry
 * point, resolved from `from`, has to export `connector`, a `ConnectorHost`. Every tool name has to
 * be unique across connectors, since a run's gateway takes tools by name.
 */
export async function loadConnectors(options: LoadConnectorsOptions): Promise<LoadedConnector[]> {
	const loaded: LoadedConnector[] = []
	const owners = new Map<string, string>()
	for (const { package: name } of options.connectors) {
		const host = await importHost(name, options.from)
		const directory = path.join(options.directory, host.name)
		await mkdir(directory, { recursive: true, mode: 0o700 })
		const credentials = connectorCredentials(options.credentials, host.name)
		const hostOptions = { directory, credentials }
		const settingsCheckOptions = (sites: readonly string[]): MissingSettingsOptions => ({
			directory,
			credentials: Object.freeze({
				get: (credential: string, abortSignal: AbortSignal) => options.credentials.get(credential, abortSignal),
			}),
			sites,
		})
		const signInCount = { finished: 0 }
		const sessionChanges = fanOut<undefined>()
		const ownSignIns: OwnSignIns = {
			count: signInCount,
			needed: () => {
				sessionChanges.announce(undefined)
			},
		}
		const tools = host.tools(hostOptions).map((tool) => withOwnSignIns(host.name, tool, ownSignIns))
		for (const tool of tools) {
			const owner = owners.get(tool.name)
			if (owner !== undefined && owner !== name) throw new Error(`Connectors ${owner} and ${name} both bring a host tool ${tool.name}.`)
			owners.set(tool.name, name)
		}
		const { signIn, session, sites, registries, missingSettings } = host
		loaded.push({
			package: name,
			name: host.name,
			tools,
			...(signIn === undefined
				? {}
				: {
						signIn: async (context: SignInContext) => {
							await signIn({ ...context, credentials })
							signInCount.finished++
							sessionChanges.announce(undefined)
						},
						onSessionChange: sessionChanges.onChange,
						...(session === undefined
							? {}
							: { session: (abortSignal: AbortSignal, site?: string) => session(hostOptions, abortSignal, site) }),
					}),
			...(sites === undefined ? {} : { sites }),
			...(registries === undefined ? {} : { registries: withOwnRegistrySignIns(host.name, registries(hostOptions), ownSignIns) }),
			...(missingSettings === undefined
				? {}
				: {
						missingSettings: async (declared: readonly string[], abortSignal: AbortSignal) =>
							checkedMissingSettings(host.name, await missingSettings(settingsCheckOptions(declared), abortSignal)),
					}),
		})
	}
	return loaded
}

/** A connector's sign-ins, as its tools and registries see them. */
interface OwnSignIns {
	/** How many sign-ins to the connector have finished since the engine loaded it. */
	readonly count: { readonly finished: number }
	/** Says that the connector's work asked for a sign-in to its own service: its session is over. */
	readonly needed: () => void
}

/** `tool`, as the engine runs it for `connector`: see {@link withOwnSignInRules}. */
function withOwnSignIns(connector: string, tool: HostTool, signIns: OwnSignIns): HostTool {
	return Object.freeze<HostTool>({
		name: tool.name,
		run: (input, context) => withOwnSignInRules(connector, tool.name, signIns, () => tool.run(input, context)),
	})
}

/** A connector's registries, under the same rules as its tools: see {@link withOwnSignInRules}. */
function withOwnRegistrySignIns(connector: string, resolveTarget: ResolveRegistryTarget, signIns: OwnSignIns): ResolveRegistryTarget {
	return (request, abortSignal) => withOwnSignInRules(connector, request.registry.name, signIns, () => resolveTarget(request, abortSignal))
}

/**
 * Runs `work` of `connector`, named `what` for the error:
 *
 * - a sign-in it asks for has to be to its own connector's service. One to another connector's is
 *   a plain failure, so a connector can't make runs wait for a sign-in that isn't its own;
 * - when a sign-in to its connector finished while it ran, the work may have read the store just
 *   before the session was written: it runs once more before it asks for another sign-in. Work
 *   that asks for one has changed nothing yet, so running it again is safe;
 * - a sign-in it asks for in the end says the session is over, for views that show it.
 */
async function withOwnSignInRules<Result>(
	connector: string,
	what: string,
	signIns: OwnSignIns,
	work: () => Promise<Result>,
): Promise<Result> {
	try {
		return await retriedAfterSignIn(connector, what, signIns, work)
	} catch (error) {
		if (signInOf(error)?.connector === connector) signIns.needed()
		throw error
	}
}

/** Runs `work`, and once more when it asked for a sign-in and one finished meanwhile. */
async function retriedAfterSignIn<Result>(
	connector: string,
	what: string,
	signIns: OwnSignIns,
	work: () => Promise<Result>,
): Promise<Result> {
	const finishedBefore = signIns.count.finished
	try {
		return await ownSignInsOnly(connector, what, work)
	} catch (error) {
		if (signInOf(error) === undefined || signIns.count.finished === finishedBefore) throw error
		return ownSignInsOnly(connector, what, work)
	}
}

/** Runs `work`, and turns its ask for a sign-in to another connector's service into a plain failure. */
async function ownSignInsOnly<Result>(connector: string, what: string, work: () => Promise<Result>): Promise<Result> {
	try {
		return await work()
	} catch (error) {
		const signInTo = signInOf(error)?.connector
		if (signInTo === undefined || signInTo === connector) throw error
		throw new Error(`${what} asked for a sign-in to ${signInTo}, not to its own connector ${connector}: ${messageOf(error)}`, {
			cause: error,
		})
	}
}

async function importHost(name: string, from: string): Promise<ConnectorHost> {
	const specifier = `${name}/${hostEntry}`
	let url: string
	try {
		url = resolve(specifier, pathToFileURL(path.join(from, 'package.json')).href)
	} catch (error) {
		throw new Error(`Connector ${name} isn't installed in ${from}, or has no ${hostEntry} entry point: ${messageOf(error)}`, {
			cause: error,
		})
	}
	const parsed = HostModule.safeParse(await import(url))
	if (!parsed.success) throw new Error(`${specifier} doesn't export a connector host: export \`connector\` made with connectorHost.`)
	const { name: connectorName, tools, signIn, session, sites, registries, missingSettings } = parsed.data.connector
	return {
		name: connectorName,
		tools,
		...(signIn === undefined ? {} : { signIn }),
		...(session === undefined ? {} : { session }),
		...(sites === undefined ? {} : { sites }),
		...(registries === undefined ? {} : { registries }),
		...(missingSettings === undefined ? {} : { missingSettings }),
	}
}
