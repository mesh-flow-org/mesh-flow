# @mesh-flow/sandbox-image

Sandbox images from a Dockerfile in a mesh-flow app. An app whose sandbox is `dockerfile({ path })` (from `@mesh-flow/core`) has its image built by the engine, so no image has to be pushed to a registry first. This package holds what the build and the engine share about it:

- `readDockerfile(text)` reads a Dockerfile into its base image and steps, or into its problems: every line outside the subset that every sandbox backend builds the same;
- `contextFiles(directory, dockerfile, abortSignal)` finds the files of the build context that the `COPY` steps take, without what `.dockerignore` leaves out. Patterns match as Docker's do, names that start with a `.` too, and a symbolic link a `COPY` would take is refused, also a folder on its way. Only the context's own `.dockerignore` is read, not one named after the Dockerfile;
- `imageSourceHash(text, files, abortSignal)` hashes the Dockerfile and those files, so an unchanged source is never built twice;
- `writeOciArchive(options)` packs a built root filesystem as an OCI archive with one layer, what every sandbox backend imports.

How the image is built, and on which base image digest, is under [Building the image](#building-the-image).

## The Dockerfile subset

E2B builds a template from a Dockerfile with only some of its instructions, and the other backends keep to the same, so a sandbox is the same on all of them. A Dockerfile is for installing software, so it takes:

- one `FROM` with an image, without flags, a stage name or variables: no multi-stage builds;
- `RUN`, as a shell command or a JSON array, without flags such as `--mount` and without heredocs;
- `COPY` of paths or patterns in the build context, without flags, heredocs, quotes, escapes or variables. It copies files, not empty folders, and a source that `.dockerignore` leaves no file of is refused;
- `WORKDIR`, `USER`, `ENV` and `ARG`.

`ADD`, `CMD`, `ENTRYPOINT`, `EXPOSE`, `VOLUME`, `HEALTHCHECK`, `LABEL`, `SHELL` and the rest are refused, each with why, and so are parser directives such as `# syntax=`. There are no build arguments and no build secrets: whatever needs a credential goes through the gateway when a run needs it.

```ts
import { readFile } from 'node:fs/promises'
import { duration } from '@mesh-flow/duration'
import { contextFiles, imageSourceHash, readDockerfile } from '@mesh-flow/sandbox-image'

const abortSignal = duration.of('1m').toAbortSignal()
const dockerfileText = await readFile('sandbox/Dockerfile', 'utf8')
const reading = readDockerfile(dockerfileText)
if (!reading.success) throw new Error(reading.problems.join('\n'))

const reached = await contextFiles('sandbox', reading.dockerfile, abortSignal)
if (!reached.success) throw new Error(reached.problems.join('\n'))

const hash = await imageSourceHash(dockerfileText, reached.files, abortSignal)
```

## Building the image

The engine builds the image when the app is deployed. These are what it builds with:

- `baseImageDigest(image, abortSignal)` looks up the digest the base image's tag points at now, so a newer base image builds the image again; a registry that doesn't answer within 30 seconds counts as unreachable. `pinnedImage(image, digest)` names exactly that image, which a sandbox backend's own build pulls;
- `findImageBuilder(abortSignal)` says whether Docker 25 or newer, running Linux containers, or Podman is there to build with;
- `buildImageWith(options)` builds the Dockerfile with that tool and saves the image as an OCI archive, which a sandbox backend imports.

```ts
import { duration } from '@mesh-flow/duration'
import { baseImageDigest, buildImageWith, findImageBuilder } from '@mesh-flow/sandbox-image'

const abortSignal = duration.of('10m').toAbortSignal()
const base = await baseImageDigest('node:26-slim', abortSignal)
if (!base.success) console.warn(base.problem)

const tool = await findImageBuilder(abortSignal)
if (tool === undefined) throw new Error('Building the sandbox image needs Docker 25 or newer, or Podman.')

await buildImageWith({
	tool,
	dockerfile: 'sandbox/Dockerfile',
	context: 'sandbox',
	archive: 'image.tar',
	log: console.log,
	abortSignal,
})
```

## The build proxy

A build reaches the network only through a build proxy, which the engine starts for each build. It checks each destination after resolving it, connects to the address it checked, and logs what it reached and what it refused. A refusal answers 403, and a destination it can't look up or reach, or a check that fails, 502. `internetOnly` refuses this machine and its local networks, such as the cloud's metadata address. A backend gets its endpoints: a Unix socket (a named pipe on Windows), which the forwarder in a build sandbox forwards `127.0.0.1:3128` to, and a loopback address for a backend that proxies a sandbox's connections itself.

```ts
import { duration } from '@mesh-flow/duration'
import { internetOnly, startBuildProxy } from '@mesh-flow/sandbox-image'

const proxy = await startBuildProxy({
	checkDestination: internetOnly,
	log: console.log,
	abortSignal: duration.of('10m').toAbortSignal(),
})
console.log(proxy.socket, proxy.address)
await proxy.close()
```

The forwarder is a static Linux binary, built from Go for amd64 and arm64 with the package (Go 1.24 or newer). `forwarderBinary()` is the path of the one for this machine's architecture, and `proxyEnvironment()` is what a build step's environment needs to use it.

## Pack a built image

A builder that ends with a root filesystem in a folder packs it for the sandbox backends. It needs GNU tar, which keeps owners, modes and special files:

```ts
import { duration } from '@mesh-flow/duration'
import { writeOciArchive } from '@mesh-flow/sandbox-image'

await writeOciArchive({
	rootfs: '/var/lib/mesh-flow/build/rootfs',
	environment: ['PATH=/usr/local/bin:/usr/bin:/bin'],
	workingDirectory: '/',
	archive: '/var/lib/mesh-flow/build/image.tar',
	abortSignal: duration.of('10m').toAbortSignal(),
})
```
