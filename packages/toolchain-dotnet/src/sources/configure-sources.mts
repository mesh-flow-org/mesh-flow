import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { PackageRegistry, ToolContext } from '@mesh-flow/core'
import { tool } from '@mesh-flow/core'
import { z } from 'zod'
import { movedConfig, sourcesConfig, type NugetSource } from './nuget-config.mts'
import { userConfigFile } from './user-config-file.mts'

/** The NuGet sources to restore from, as registries the sandbox lists. */
export interface SourcesOptions {
	/**
	 * The registries to restore from, in this order: each one needs a NuGet URL, as `nugetOrg` and a
	 * `codeArtifact` repository have, and has to be in the sandbox's `registries` too.
	 */
	readonly sources: readonly PackageRegistry[]
}

/** A config to restore with, such as the one a checkout's CI passes with `--configfile`. */
export interface ConfigFileOptions {
	/** The config's absolute path, such as `path.join(repository.directory, '.nuget', 'nuget.config')`. */
	readonly configFile: string
}

/** What `configureSources` sets up: either the sources themselves, or a config that names them. */
export type ConfigureSourcesOptions = SourcesOptions | ConfigFileOptions

/** The package format whose URL a registry's `urls` has for NuGet. */
const nugetFormat = 'nuget'

/** An absolute path, which the tool's input takes so a rerun reads the same file. */
const AbsolutePath = z.string().refine((file) => path.isAbsolute(file), 'Use an absolute path.')

/** Writes the user-level config as a tool, so a run's events show it. A rerun writes the same file again. */
const configureTool = tool('dotnetConfigureSources', {
	description: 'Sets the NuGet sources the .NET CLI restores from in the sandbox, in its user-level config',
	input: z.union([
		z.object({ sources: z.array(z.object({ name: z.string().min(1), url: z.url() })).min(1) }),
		z.object({ configFile: AbsolutePath }),
	]),
	action: async (input, { abortSignal }): Promise<string> => {
		const config =
			'sources' in input
				? sourcesConfig(input.sources)
				: movedConfig(await readFile(input.configFile, { encoding: 'utf8', signal: abortSignal }), path.dirname(input.configFile))
		const file = userConfigFile()
		await mkdir(path.dirname(file), { recursive: true })
		await writeFile(file, config, { signal: abortSignal })
		return file
	},
	describe: (input) => ('sources' in input ? input.sources.map((source) => source.name).join(', ') : input.configFile),
})

/** The NuGet source a registry is, by its NuGet URL. */
function sourceOf(registry: PackageRegistry): NugetSource {
	const url = registry.urls?.[nugetFormat]
	if (url === undefined)
		throw new Error(`${registry.name} has no NuGet URL in its urls, so NuGet can't restore from it: use a registry that serves NuGet.`)
	return { name: registry.name, url }
}

/**
 * Sets the NuGet sources every `dotnet` in the sandbox restores from, in the user-level
 * `NuGet.Config`, outside the checkout, so nothing of it ends up in a commit: the restore of
 * `dotnet.installDependencies`, the implicit restore of a build or test, and an agent's own
 * commands. Call it before the first of those, for a checkout whose config at its root doesn't
 * name the sources it restores from.
 *
 * With `sources`, the config lists those registries and only them, without credentials: the
 * run's package proxy fetches them, and adds a connector's credential on the host. With
 * `configFile`, it's a copy of that config, such as the `.nuget/nuget.config` a checkout's CI
 * passes with `--configfile`, with the folders it names relative to itself, such as a local feed,
 * made absolute. Either replaces the user-level config there was.
 *
 * A config at or above the checkout still applies on top of it, as NuGet merges them: one with
 * `<clear />` in its sources drops these.
 *
 * @param options - `sources`: the registries, in order. Or `configFile`: the config to copy, by its absolute path.
 * @param context - Leave it out in workflow code, where the run's signal stops the call. Pass the
 * context a tool's action got when you call this from a tool of your own.
 * @returns The user-level config it wrote.
 * @throws When a source has no NuGet URL, the config file can't be read, and with the stop's reason, when the run stops.
 *
 * @example A CodeArtifact repository, then nuget.org
 * ```ts
 * await dotnet.configureSources({
 * 	sources: [privateRegistry, nugetOrg],
 * })
 * const dependencies = await dotnet.installDependencies(repository)
 * ```
 *
 * @example The config the checkout's CI restores with
 * ```ts
 * await dotnet.configureSources({
 * 	configFile: path.join(repository.directory, '.nuget', 'nuget.config'),
 * })
 * ```
 */
export async function configureSources(options: ConfigureSourcesOptions, context?: ToolContext): Promise<string> {
	const input = 'sources' in options ? { sources: options.sources.map(sourceOf) } : { configFile: options.configFile }
	return configureTool(input, context)
}
