import { fileURLToPath } from 'node:url'
import { ociArchitecture } from './oci.mts'

/** The architectures the forwarder is built for: those {@link ociArchitecture} names. */
export const forwarderArchitectures = ['amd64', 'arm64'] as const

/** One of {@link forwarderArchitectures}. */
export type ForwarderArchitecture = (typeof forwarderArchitectures)[number]

/** Where a build sandbox has the forwarder, mounted read-only. */
export const forwarderMount = '/.mesh-flow-build-forwarder'

/** Where a build sandbox has the folder of the build proxy's Unix socket, which the forwarder forwards to. */
export const proxySocketMount = '/.mesh-flow-build-proxy'

/** The loopback address the forwarder listens on inside a build sandbox, which `HTTP_PROXY` points at. */
export const forwarderAddress = '127.0.0.1:3128'

/**
 * The forwarder for sandboxes of `architecture`, a static Linux binary: it runs inside a build
 * sandbox with no network and forwards `HTTP_PROXY` connections to the engine's build proxy. It's
 * built by this package's `build` script, which needs Go.
 */
export function forwarderBinary(architecture: ForwarderArchitecture = ociArchitecture()): string {
	return fileURLToPath(new URL(`../forwarder/bin/linux-${architecture}/mesh-flow-forwarder`, import.meta.url))
}

/** What a step in a build sandbox gets to reach the network: the forwarder as its proxy, for HTTP and HTTPS. */
export function proxyEnvironment(): Readonly<Record<string, string>> {
	const url = `http://${forwarderAddress}`
	// Node.js's own fetch takes the proxy only when asked to.
	return { HTTP_PROXY: url, HTTPS_PROXY: url, http_proxy: url, https_proxy: url, NO_PROXY: '', no_proxy: '', NODE_USE_ENV_PROXY: '1' }
}
