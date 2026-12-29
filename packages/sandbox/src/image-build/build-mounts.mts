/** Where a build sandbox has the build context, read-only, for a `COPY` to take files from. */
export const buildContextMount = '/.mesh-flow-build-context'

/** Where a build sandbox has a writable folder of the host's, which the packed root filesystem goes into. */
export const buildOutputMount = '/.mesh-flow-build-output'

/** Where a build sandbox has the forwarder, mounted read-only. */
export const forwarderMount = '/.mesh-flow-build-forwarder'

/** Where a build sandbox has the folder of the build proxy's Unix socket, which the forwarder forwards to. */
export const proxySocketMount = '/.mesh-flow-build-proxy'
