import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { tool, type PackageRegistry, type ToolContext } from '@mesh-flow/core'
import { z } from 'zod'

/** The npm registries to install from, as registries the sandbox lists. */
export interface RegistriesOptions {
	/** The registry for every package without a scope of its own. Default: npm's own default, the npm registry. */
	readonly default?: PackageRegistry
	/** The registry for each scope's packages, by the scope, such as `'@example'`. */
	readonly scopes?: Readonly<Record<string, PackageRegistry>>
}

/** The package format whose URL a registry's `urls` has for npm. */
const npmFormat = 'npm'

/** An npm scope, as `.npmrc` names it before `:registry`. */
const Scope = z.string().regex(/^@[a-z0-9][\w.-]*$/, 'Use an npm scope, such as @example.')

/** An `https` registry URL, as `.npmrc` takes it: a value on one line. */
const RegistryUrl = z.url({ protocol: /^https$/ })

/** A registry as the tool takes it: its name, to title the call, and its npm URL. */
const NpmrcRegistry = z.object({ name: z.string().min(1), url: RegistryUrl })

/** The parsed `NpmrcRegistry`. */
type NpmrcRegistry = z.output<typeof NpmrcRegistry>

/** The registries the tool sets, by their names and npm URLs. */
const RegistriesInput = z.object({
	default: NpmrcRegistry.optional(),
	scopes: z.array(NpmrcRegistry.extend({ scope: Scope })),
})

/** The title of a call that sets no registry, so npm installs from its own default. */
const noRegistriesTitle = "npm's default registry"

/**
 * The registries a call set, by name, such as `npm, cloud packages for @example`, or npm's
 * default registry when it set none, to title it in the run view.
 */
export function registriesTitle(input: z.output<typeof RegistriesInput>): string {
	const names = [
		...(input.default === undefined ? [] : [input.default.name]),
		...input.scopes.map(({ scope, name }) => `${name} for ${scope}`),
	]
	return names.length === 0 ? noRegistriesTitle : names.join(', ')
}

/** Writes the user-level `.npmrc` as a tool, so a run's events show it. A rerun writes the same file again. */
const configureTool = tool('nodeConfigureRegistries', {
	description: 'Sets the npm registries package managers install from in the sandbox, in the user-level .npmrc',
	input: RegistriesInput,
	action: async (input, { abortSignal }): Promise<string> => {
		const lines = [
			...(input.default === undefined ? [] : [`registry=${input.default.url}`]),
			...input.scopes.map(({ scope, url }) => `${scope}:registry=${url}`),
		]
		const file = userConfigFile()
		await mkdir(path.dirname(file), { recursive: true })
		await writeFile(file, `${lines.join('\n')}\n`, { signal: abortSignal })
		return file
	},
	describe: registriesTitle,
})

/** The user-level config npm reads: the one `npm_config_userconfig` names, or `~/.npmrc`. */
function userConfigFile(): string {
	return process.env['npm_config_userconfig'] ?? process.env['NPM_CONFIG_USERCONFIG'] ?? path.join(homedir(), '.npmrc')
}

/** The name and npm URL of a registry, as the tool takes them. Throws when it has no npm URL. */
function npmrcRegistryOf(registry: PackageRegistry): NpmrcRegistry {
	const url = registry.urls?.[npmFormat]
	if (url === undefined)
		throw new Error(`${registry.name} has no npm URL in its urls, so npm can't install from it: use a registry that serves npm.`)
	return { name: registry.name, url }
}

/**
 * Sets the registries npm, and pnpm through it, install from in the sandbox, in the user-level
 * `.npmrc`, outside the checkout, so nothing of it ends up in a commit: the install of
 * `node.installDependencies` and an agent's own commands. Call it before the first of those, for
 * a checkout whose `.npmrc` doesn't name the registries it installs from.
 *
 * The config names the registries without credentials: the run's package proxy fetches them, and
 * adds a connector's credential on the host. Each one has to be in the sandbox's `registries`
 * too. It replaces the user-level `.npmrc` there was. A checkout's own `.npmrc` still wins where it
 * names a registry too.
 *
 * @param options - `default`: the registry for packages without a scope of their own. `scopes`:
 * the registry for each scope.
 * @param context - Leave it out in workflow code, where the run's signal stops the call. Pass the
 * context a tool's action got when you call this from a tool of your own.
 * @returns The user-level config it wrote.
 * @throws When a registry has no npm URL, a scope isn't one, and with the stop's reason, when the run stops.
 *
 * @example A CodeArtifact repository for one scope
 * ```ts
 * await node.configureRegistries({
 * 	default: npmRegistry,
 * 	scopes: {
 * 		'@example': privateRegistry,
 * 	},
 * })
 * const dependencies = await node.installDependencies(repository)
 * ```
 */
export async function configureRegistries(options: RegistriesOptions, context?: ToolContext): Promise<string> {
	const scopes = Object.entries(options.scopes ?? {}).map(([scope, registry]) => ({ scope, ...npmrcRegistryOf(registry) }))
	return configureTool({ default: options.default === undefined ? undefined : npmrcRegistryOf(options.default), scopes }, context)
}
