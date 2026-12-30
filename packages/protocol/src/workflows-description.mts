import { z } from 'zod'
import { BuildNetworkRule } from './build-network.mts'
import { ConnectorSite } from './connector-site.mts'
import { ToolName } from './gateway-call.mts'
import { ModelConfiguration, ModelProviderDescription } from './model-provider.mts'
import { PackageRegistry } from './package-registry.mts'

/** A JSON Schema, as a plain object. */
export const JsonSchema = z.record(z.string(), z.unknown())
export type JsonSchema = z.infer<typeof JsonSchema>

/** What can start a run: a button in the UI, a webhook delivery or a schedule. */
export const TriggerKind = z.enum(['user', 'webhook', 'schedule'])
export type TriggerKind = z.infer<typeof TriggerKind>

/**
 * How a webhook delivery is signed, checked by the engine before anything else:
 *
 * - `secret-header`: the secret itself in a header, as GitLab sends it (`x-gitlab-token`);
 * - `hmac-sha256`: the hex HMAC-SHA256 of the raw body with the secret, in a header after
 *   `prefix`, as GitHub sends it (`x-hub-signature-256`, `sha256=`) and most others.
 */
export const SignatureScheme = z.discriminatedUnion('scheme', [
	z.object({ scheme: z.literal('secret-header'), header: z.string().min(1) }),
	z.object({ scheme: z.literal('hmac-sha256'), header: z.string().min(1), prefix: z.string() }),
])
export type SignatureScheme = z.infer<typeof SignatureScheme>

/** A workflow the entry file's modules define, with its parameters as JSON Schema (their input side). */
export const WorkflowDescription = z.object({ name: z.string().min(1), parameters: JsonSchema })
export type WorkflowDescription = z.infer<typeof WorkflowDescription>

/** One trigger of the entry file. Its `id` is unique per kind. */
export const TriggerDescription = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('user'), id: z.string().min(1), workflow: z.string().min(1) }),
	z.object({
		kind: z.literal('webhook'),
		id: z.string().min(1),
		workflow: z.string().min(1),
		/** The input side of the trigger's schema: what the engine checks a payload against. */
		payload: JsonSchema,
		signature: SignatureScheme,
		/** The header that names a delivery. Without it, a delivery is named by a hash of its body. */
		deliveryHeader: z.string().min(1).optional(),
	}),
	z.object({
		kind: z.literal('schedule'),
		id: z.string().min(1),
		workflow: z.string().min(1),
		cron: z.string().min(1),
		/** The fixed parameters, for showing. The run takes them from the entry file itself. */
		parameters: z.unknown().optional(),
	}),
])
export type TriggerDescription = z.infer<typeof TriggerDescription>

/** What a sandbox gets, whatever its image is made from: its resources and the package registries it restores from. */
const sandboxResourceFields = {
	cpus: z.int().positive(),
	memoryMb: z.int().positive(),
	registries: z.array(PackageRegistry).readonly().default([]),
}

/** A sandbox from an OCI image on a registry, such as `node:26-slim`. */
export const ImageSandboxDescription = z.strictObject({
	image: z.string().min(1),
	...sandboxResourceFields,
})
export type ImageSandboxDescription = z.infer<typeof ImageSandboxDescription>

/**
 * A sandbox from a Dockerfile in the app's repository, which the engine builds into an image. Both
 * paths are relative to the app's folder (where its `package.json` is), with `/` between folders.
 */
export const DockerfileSandboxDescription = z.strictObject({
	dockerfile: z.strictObject({
		/** The Dockerfile, such as `Dockerfile` or `sandbox/Dockerfile`. */
		path: z.string().min(1),
		/** The folder its `COPY` steps copy from: the build context. */
		context: z.string().min(1),
	}),
	/** The hosts its build's `RUN` steps may reach, and may not. None: no network for them at all. */
	network: z.array(BuildNetworkRule).readonly(),
	...sandboxResourceFields,
})
export type DockerfileSandboxDescription = z.infer<typeof DockerfileSandboxDescription>

/**
 * The sandbox every run of the app gets: an OCI image, or a Dockerfile the engine builds one from,
 * its resources, and the package registries it restores from. It has no network: package fetches
 * go through the gateway. The engine checks it again against what its backends take. Both kinds are
 * strict, so a sandbox with an image and a Dockerfile is refused rather than read as either.
 */
export const SandboxDescription = z.union([ImageSandboxDescription, DockerfileSandboxDescription])
export type SandboxDescription = z.infer<typeof SandboxDescription>

/** Whether `sandbox` is built from a Dockerfile, rather than an image on a registry. */
export function isDockerfileSandbox(sandbox: SandboxDescription): sandbox is DockerfileSandboxDescription {
	return 'dockerfile' in sandbox
}

/** The highest TCP port there is. */
const lastPort = 65_535

/**
 * Where the local UI (`mesh-flow ui`, `mesh-flow dev --ui`) listens for this app, as its config
 * says. Unset, it tries port 4800 and moves on to the next free one.
 */
export const UiSettings = z.object({
	/** The port on 127.0.0.1 it tries first. `0` takes any free one. */
	port: z.int().min(0).max(lastPort).optional(),
	/** Fail when `port` is taken, rather than move on to the next free one. */
	strictPort: z.boolean().optional(),
})
export type UiSettings = z.infer<typeof UiSettings>

/**
 * What an entry file declares: its sandbox, every workflow its modules define, what can start them,
 * the host tools its modules call through the gateway, which are all a run's gateway takes, the
 * connector sites its modules declare, and its model providers with the models its agents need.
 */
export const WorkflowsDescription = z.object({
	sandbox: SandboxDescription,
	workflows: z.array(WorkflowDescription),
	triggers: z.array(TriggerDescription),
	/** Apps built before the gateway list none. */
	tools: z.array(ToolName).default([]),
	/** The connectors' sites its modules declare, such as a GitLab of the team's own: the only ones its runs reach. */
	sites: z.array(ConnectorSite).default([]),
	/** The model providers the app's config declares, in the order a model is looked up. */
	providers: z.array(ModelProviderDescription),
	/** The model ids of each of the app's agents, which a trigger checks against the providers before it starts a run. */
	models: z.array(ModelConfiguration),
	/** Where the local UI listens. Default: nothing set. */
	ui: UiSettings.default({}),
})
export type WorkflowsDescription = z.infer<typeof WorkflowsDescription>
