/** How a build runs a script: with the image's own shell, as a Docker build runs a `RUN` line. */
export const shell = ['/bin/sh', '-c'] as const

/** What a build's own scripts get as `$0`, the name they run under, before their arguments. */
export const scriptName = 'mesh-flow-build'
