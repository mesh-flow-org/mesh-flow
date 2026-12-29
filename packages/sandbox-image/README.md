# @mesh-flow/sandbox-image

Sandbox images from a Dockerfile in a mesh-flow app. An app whose sandbox is `dockerfile({ path })` (from `@mesh-flow/core`) has its image built by the engine, so no image has to be pushed to a registry first. This package holds what the build and the engine share about it:

- `readDockerfile(text)` reads a Dockerfile into its base image and steps, or into its problems: every line outside the subset that every sandbox backend builds the same;
- `contextFiles(directory, dockerfile, abortSignal)` finds the files of the build context that the `COPY` steps take, without what `.dockerignore` leaves out. Patterns match as Docker's do, names that start with a `.` too, and a symbolic link a `COPY` would take is refused, also a folder on its way. Only the context's own `.dockerignore` is read, not one named after the Dockerfile, and it's read as Docker does on Linux, whatever the machine;
- `copyPatternMatches(directory, source, abortSignal)` gives what one `COPY` pattern matches in the context, as paths, so a build can copy each, also a name that starts with a `.`;
- `imageSourceHash(text, files, abortSignal)` hashes the Dockerfile and those files, so an unchanged source is never built twice;
- `writeOciArchive(options)` packs a built root filesystem as an OCI archive with one layer, what the gVisor and microsandbox backends import, and says how far it has come.

Which base image digest the image is built on is under [The base image](#the-base-image), and how a build reaches the network under [The build proxy](#the-build-proxy).

## Install

```bash
pnpm add @mesh-flow/sandbox-image@alpha
```

The packages are on the `alpha` dist-tag until the first stable release. Update all `@mesh-flow/*`
packages together while on alpha: alphas may break each other.

## The Dockerfile subset

E2B builds a template from a Dockerfile with only some of its instructions, and the other backends keep to the same, so a sandbox is the same on all of them. A Dockerfile is for installing software, so it takes:

- one `FROM` with an image, without flags, a stage name or variables: no multi-stage builds;
- `RUN`, as a shell command or a JSON array, without flags such as `--mount` and without heredocs;
- `COPY` of paths or patterns in the build context, without flags, heredocs, quotes, escapes or variables. It copies files, not empty folders, and a source that `.dockerignore` leaves no file of is refused;
- `WORKDIR`, `USER`, `ENV` and `ARG`, with variables as `$NAME`, `${NAME}`, `${NAME:-word}` and `${NAME:+word}` (or `-` and `+` without the `:`). Other forms, such as `${NAME%%.*}`, are refused; a `RUN` can use whatever its shell knows. Give each `ARG` without a default a line of its own.

`ADD`, `CMD`, `ENTRYPOINT`, `EXPOSE`, `VOLUME`, `HEALTHCHECK`, `LABEL`, `SHELL` and the rest are refused, each with why, and so are parser directives such as `# syntax=` and a line that ends in two backslashes. No build arguments are passed in, but an `ARG` without a default that names a platform argument of BuildKit's, such as `ARG TARGETARCH`, gets its value. There are no build secrets: whatever needs a credential goes through the gateway when a run needs it.

```ts
import { readFile } from 'node:fs/promises'
import { duration } from '@mesh-flow/duration'
import { contextFiles, imageSourceHash, readDockerfile } from '@mesh-flow/sandbox-image'

const abortSignal = duration.of('1m').toAbortSignal()
const dockerfileText = await readFile('sandbox/Dockerfile', 'utf8')
const reading = readDockerfile(dockerfileText)
if (!reading.success) throw new Error(reading.problems.join('\n'))

const contextReading = await contextFiles('sandbox', reading.dockerfile, abortSignal)
if (!contextReading.success) throw new Error(contextReading.problems.join('\n'))

const hash = await imageSourceHash(dockerfileText, contextReading.files, abortSignal)
```

## The base image

`baseImageDigest(image, abortSignal)` looks up the digest the base image's tag points at now, so a newer base image builds the image again; a registry that doesn't answer within 30 seconds counts as unreachable. `pinnedImage(image, digest)` names exactly that image, which a sandbox backend's build pulls. The build itself is the sandbox backend's (`buildImage` in [`@mesh-flow/sandbox`](../sandbox/README.md)).

```ts
import { duration } from '@mesh-flow/duration'
import { baseImageDigest, pinnedImage } from '@mesh-flow/sandbox-image'

const abortSignal = duration.of('1m').toAbortSignal()
const image = 'node:26-slim'
const base = await baseImageDigest(image, abortSignal)
// Offline, or a registry that wants a sign-in: the tag as it stands.
if (!base.success) console.warn(base.problem)
const pinned = base.success ? pinnedImage(image, base.digest) : image
console.log(`Building on ${pinned}`)
```

## The build proxy

A build reaches the network only through a build proxy, which the engine starts for each build. It asks `checkHost` about a host's name first, so a name it refuses is never looked up, then resolves the name itself, asks `checkDestination` about the addresses, connects to the address it checked, and logs what it reached and what it refused. A refusal answers 403, and a destination it can't look up or reach, or a check that fails, 502.

The engine's host check is the network of the app's `dockerfile({ build: { network } })` (see [`@mesh-flow/core`](../core/README.md)); `anyHost` leaves every name to the destination check. `internetOnly` refuses the engine's machine and its local networks, such as the cloud's metadata address.

A `CONNECT` to an address, as a backend that resolves names itself sends, is answered first and then goes by the name the client sends in it, in its TLS ClientHello or its HTTP `Host`: one that names no host that way, or stops sending before it does, is dropped. A plain HTTP request goes to the first checked address that answers, on a connection of its own, and a body sent in chunks goes on in chunks. A backend gets its endpoints: a Unix socket (a named pipe on Windows), which the forwarder in a build sandbox forwards `127.0.0.1:3128` to, and a loopback address for a backend that proxies a sandbox's connections itself.

```ts
import { duration } from '@mesh-flow/duration'
import { gvisorBackend } from '@mesh-flow/sandbox/gvisor'
import { anyHost, internetOnly, startBuildProxy } from '@mesh-flow/sandbox-image'

const abortSignal = duration.of('10m').toAbortSignal()
const backend = gvisorBackend({ directory: '.mesh-flow/sandboxes' })
const proxy = await startBuildProxy({
	checkHost: anyHost,
	checkDestination: internetOnly,
	log: console.log,
	abortSignal,
})
try {
	await backend.buildImage({
		dockerfile: 'sandbox/Dockerfile',
		context: 'sandbox',
		archive: 'sandbox-image.tar',
		cpus: 2,
		memoryMb: 2048,
		proxy,
		log: console.log,
		abortSignal,
	})
} finally {
	await proxy.close()
}
```

The forwarder is a static Linux binary, built from Go for amd64 and arm64 with the package (Go 1.24 or newer). `forwarderBinary()` is the path of the one for this machine's architecture, and `proxyEnvironment()` is what a build step's environment needs to use it.

## Pack a built image

A builder packs what it built for the sandbox backends, as the backends' own builder does: the root filesystem as a tar with the paths from `.`, packed with GNU tar, which keeps owners, modes and special files. It has to be a file, not a link or a pipe, as a build step could leave in its place. A builder that has the root filesystem in a folder instead passes it as `rootfs`, and it's packed here:

```ts
import { duration } from '@mesh-flow/duration'
import { writeOciArchive } from '@mesh-flow/sandbox-image'

await writeOciArchive({
	layer: '/var/lib/mesh-flow/build/layer.tar',
	environment: ['PATH=/usr/local/bin:/usr/bin:/bin'],
	workingDirectory: '/',
	archive: '/var/lib/mesh-flow/build/image.tar',
	abortSignal: duration.of('10m').toAbortSignal(),
})
```

Packing an image reads and writes all of it more than once, which takes a while for a big one, so `progress` hears how far each of its tasks has come: copying the layer, hashing it and writing the archive, or packing the `rootfs` first. Each update names its `task`, what it did so far as `doneBytes`, `totalBytes` when that's known, and its `state`: `running`, then `done` or `failed` as the last. `followFileGrowth` reports work that writes a file without saying how far it is, such as `tar`, by the file's size, `followTask` reports work that can't say at all as it starts and ends, and `countedBytes` is a stream for a `pipeline` that counts what flows through it.

```ts
import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { duration } from '@mesh-flow/duration'
import { followFileGrowth, writeOciArchive, type ProgressListener } from '@mesh-flow/sandbox-image'

const execFileAsync = promisify(execFile)
const abortSignal = duration.of('10m').toAbortSignal()
const buildFolder = '/var/lib/mesh-flow/build'
const layer = path.join(buildFolder, 'layer.tar')
// What the root filesystem takes, as `du` counted it: an estimate.
const rootfsBytes = 2_000_000_000
const progress: ProgressListener = ({ task, doneBytes, totalBytes, state }) => {
	console.log(task, doneBytes, totalBytes, state)
}

await followFileGrowth({
	file: layer,
	task: 'Packing the root filesystem',
	totalBytes: rootfsBytes,
	work: execFileAsync('tar', ['-cf', path.basename(layer), '--numeric-owner', '-C', path.join(buildFolder, 'rootfs'), '.'], {
		cwd: buildFolder,
		signal: abortSignal,
	}),
	progress,
	abortSignal,
})
await writeOciArchive({
	layer,
	environment: ['PATH=/usr/local/bin:/usr/bin:/bin'],
	workingDirectory: '/',
	archive: path.join(buildFolder, 'image.tar'),
	progress,
	abortSignal,
})
```
