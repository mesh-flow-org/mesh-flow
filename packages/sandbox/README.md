# `@mesh-flow/sandbox`

The sandboxes a mesh-flow run lives in, behind one interface: create one, run commands in it, pause it to disk with its memory and processes, resume it, and clean up what's left after a crash.

## Install

```bash
pnpm add @mesh-flow/sandbox@alpha
```

The packages are on the `alpha` dist-tag until the first stable release. Update all `@mesh-flow/*`
packages together while on alpha: alphas may break each other. Setting up an app is in
[`@mesh-flow/engine`](../engine/README.md#install-it-in-your-app).

Three backends, picked per machine ([design section 3](../../docs/design.md#3-architecture)):

| Backend | Where | Entry point |
|---|---|---|
| E2B | hosted runs, E2B Cloud | `@mesh-flow/sandbox/e2b` |
| microsandbox | locally, with a hypervisor (KVM, Windows Hypervisor Platform, Hypervisor.framework on Apple Silicon) | `@mesh-flow/sandbox/microsandbox` |
| gVisor | locally on Linux without one, such as CI | `@mesh-flow/sandbox/gvisor` |

The backends are separate entry points, so an engine only loads the SDK it uses.

This package is for the engine. Workflow code never sees it.

## Usage

### Pick a backend

`chooseBackend` applies the rule above to this machine and says why it chose what it did. Load only the backend it names:

```ts
import { chooseBackend, type SandboxBackend } from '@mesh-flow/sandbox'

const choice = chooseBackend({ hosted: false })
console.log(`sandbox backend: ${choice.backend} (${choice.reason})`)
if (choice.warning) console.warn(choice.warning)

const backend: SandboxBackend =
	choice.backend === 'gvisor'
		? (await import('@mesh-flow/sandbox/gvisor')).gvisorBackend({ directory: '/var/lib/mesh-flow/gvisor' })
		: (await import('@mesh-flow/sandbox/microsandbox')).microsandboxBackend()
```

Hosted, E2B takes an API key from the engine's credential store and a template per image. [Setting up E2B](#setting-up-e2b) says how to get both:

```ts
import { e2bBackend } from '@mesh-flow/sandbox/e2b'

const backend = e2bBackend({ apiKey, templates: { 'node:26-slim': 'mesh-flow-node-26' } })
```

### Create a sandbox and run commands

`sandbox.startInBackground` starts a process that outlives the call and survives a pause, such as the workflow runtime. On E2B and microsandbox it needs `setsid` (util-linux) in the image.

```ts
import { duration } from '@mesh-flow/duration'

const abortSignal = duration.of('5m').toAbortSignal()
const sandbox = await backend.create(
	{
		image: 'node:26-slim',
		cpus: 2,
		memoryMb: 2048,
	},
	abortSignal,
)

const result = await sandbox.exec(['npm', 'test'], { abortSignal, workingDirectory: '/work' })
if (result.exitCode !== 0) throw new Error(result.stderr)

await sandbox.writeFile('/srv/runtime.mjs', runtimeSource, abortSignal)
await sandbox.startInBackground(['node', '/srv/runtime.mjs'], { abortSignal, logFile: '/var/log/runtime.log' })
```

### Images built from a Dockerfile

An app's sandbox can be built from a Dockerfile ([`@mesh-flow/sandbox-image`](../sandbox-image/README.md)). The engine builds it into an OCI archive with `buildImage` on the backend itself, the same on every machine: each step runs in a sandbox of its base image, which reaches the network only through the build proxy it is given, so a `RUN` can install software, and the result is packed from inside it. `importImage` then imports the archive under the name `builtImageReference` gives a tag of that build's own, and a sandbox is created from that name, with no registry. An image already there is kept as it is, since its name is its build's own. `hasImage` says whether one is there, `builtImages` lists the images built here, which is how unused ones are found, and `removeImage` takes one away once nothing uses it. Given a `backend` and an `abortSignal`, as in the sample above:

```ts
import { randomBytes } from 'node:crypto'
import { builtImageReference } from '@mesh-flow/sandbox'
import { anyHost, internetOnly, startBuildProxy } from '@mesh-flow/sandbox-image'

const tagBytes = 16
const archive = 'image.tar'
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
		proxy,
		archive,
		cpus: 2,
		memoryMb: 2048,
		log: console.log,
		// How far packing the built image has come, task by task: `doneBytes` of about `totalBytes`.
		progress: ({ task, doneBytes, state }) => {
			console.log(task, doneBytes, state)
		},
		abortSignal,
	})
} finally {
	await proxy.close()
}

// Any hex tag of 16 to 64 digits names it; the engine takes a random one for each build.
const image = builtImageReference(randomBytes(tagBytes).toString('hex'))
await backend.importImage(archive, image, abortSignal)

const sandbox = await backend.create(
	{
		image,
		cpus: 2,
		memoryMb: 2048,
	},
	abortSignal,
)

// Remove every image built and imported here that is no longer in use.
const inUse = new Set([image])
for (const listed of await backend.builtImages(abortSignal)) {
	if (!inUse.has(listed)) await backend.removeImage(listed, abortSignal)
}
```

What such a build needs and does differently from a Docker build:

- The base image needs `/bin/sh`, GNU `tar`, and `cp`, `mkdir`, `rm`, `dirname`, `basename`, `readlink`, `chown`, `id`, `grep`, `cut` and `sleep`, which a build runs inside it: a distroless image can't be built this way. Extended attributes, such as file capabilities, aren't packed.
- A `RUN` reaches the network only through the build proxy, which the engine starts for each build. On gVisor, `HTTP_PROXY` and `HTTPS_PROXY` point it at a forwarder on the sandbox's loopback, so a tool that ignores those can't reach out. On microsandbox the VM's connections go to the proxy whatever the tool. There the proxy goes by the name the step sends in its TLS ClientHello or its HTTP `Host`, not by the address the VM connected to, and drops a connection that names no host that way, such as `git://` or ssh. A step that looks a name up itself before it connects works on microsandbox and fails on gVisor, whose build sandbox has no DNS. On both, keep `RUN` steps to downloads over HTTP and HTTPS. The proxy doesn't go through the host's own proxy settings, so on a host that only reaches the internet through a proxy, a step that downloads something fails.
- A process a `RUN` leaves in the background is ended with the step, as in a Docker build.
- An `ENV`, also the base image's, wins over an `ARG` of the same name, wherever they stand, as Docker's reference has it. BuildKit lets an `ARG` after the `ENV` win.
- A step's output is logged once the step is done, not as it goes.
- gVisor starts a sandbox as root whatever the image's `USER` says; the user only applies to the build's own `RUN` steps there.
- The base image is pulled pinned to the digest the engine looked up, when it could. That pull is removed once the build is done, unless the image was there before, as when an app names that very reference.
- A `COPY` keeps the modes and times of what it copies, owned by root; a `WORKDIR` it makes belongs to the `USER` before it, as in a Docker build. A `COPY` pattern is matched on the host, as Docker matches it, names that start with a `.` too.
- A backend builds one image at a time: a second build waits for the first. Closing the backend stops a build and removes its sandbox, and the next build removes one that a crash left.

### Pause and resume

The samples below go on from the one above, with its `backend`, `sandbox` and `abortSignal`. A run that waits for a human pauses its sandbox and keeps the paused state in the run record. It is plain JSON, and `PausedSandbox` parses it back:

```ts
import { PausedSandbox } from '@mesh-flow/sandbox'

const paused = await sandbox.pause(abortSignal)
await saveRunRecord({ ...record, paused })

// Later, maybe after a restart of the engine or the machine:
const resumed = await backend.resume(PausedSandbox.parse(record.paused), abortSignal)
```

### Shut down and reconcile

On shutdown, pause what's worth keeping and close the backend. `close` aborts calls in flight, destroys every sandbox it still runs and waits for cleanup still going, so nothing is left behind. The deadline bounds all of it:

```ts
import { duration } from '@mesh-flow/duration'

const deadline = duration.of('30s').toAbortSignal()
await Promise.allSettled(running.map((sandbox) => sandbox.pause(deadline)))
await backend.close(deadline)
```

On start, reconcile: `list` returns every mesh-flow sandbox the backend holds, also ones from a process that died, and `remove` takes away the ones the engine has no record of:

```ts
for (const held of await backend.list(abortSignal)) {
	if (!knownSandboxIds.has(held.id)) await backend.remove(held.id, abortSignal)
}
```

`abortable` bounds work that takes no signal, or may ignore it, by a signal of yours. The work keeps going, but the caller moves on when the signal aborts. Pass `discard` to clean up a value that arrives after the abort, such as a sandbox created too late:

```ts
import { duration } from '@mesh-flow/duration'
import { abortable } from '@mesh-flow/sandbox'

const deadline = duration.of('30s').toAbortSignal()
const paused = await abortable(sandbox.pause(deadline), deadline)

// `createVm` stands for any SDK call that takes no signal and makes something that mustn't leak.
const createVm = (): Promise<{ kill(): Promise<void> }> => sdk.vms.create({ image: 'node:26-slim' })
const vm = await abortable(createVm(), deadline, (late) => late.kill())
```

## Setting up E2B

The E2B backend needs two things: an API key and a template for each image a specification names.

### API key

1. Sign up or sign in at [e2b.dev](https://e2b.dev).
2. In the [API Keys tab](https://e2b.dev/dashboard?tab=keys) of the dashboard, create a key for the team the sandboxes should run in. It starts with `e2b_`.
3. Store it in the engine's credential store. The engine passes it to `e2bBackend` as `apiKey` and keeps it on the host: it never goes into a sandbox, an env var or a file in the repository.

The conformance suite reads it from `E2B_API_KEY`, as the E2B SDK does, because it runs outside the engine.

### Templates

E2B starts sandboxes from templates, not from images. Build one per image with the E2B SDK's `Template` builder; the build also fixes CPUs and memory:

```ts
import { defaultBuildLogger, Template } from 'e2b'

const template = Template().fromImage('node:26-slim')

await Template.build(template, 'mesh-flow-node-26', {
	apiKey,
	cpuCount: 2,
	memoryMB: 2048,
	onBuildLogs: defaultBuildLogger(),
})
```

Then map the image to the template's name in `templates`: `{ 'node:26-slim': 'mesh-flow-node-26' }`. A specification with an image that has no template is an error. `Template()` also starts from a Dockerfile or another template; see the [E2B docs](https://e2b.dev/docs).

### Self-hosted E2B

A [self-hosted E2B](https://github.com/e2b-dev/infra) deployment works the same way: it also needs an API key and templates, only both come from your own deployment. Create the key there, build the templates against it by passing its `domain` to `Template.build`, and pass the same `domain` to the backend:

```ts
const backend = e2bBackend({ apiKey, domain: 'e2b.internal.example', templates: { 'node:26-slim': 'mesh-flow-node-26' } })
```

## What every backend does the same

- **Every call takes an `AbortSignal`**, and aborting settles it right away. The microsandbox SDK takes no signals, so its calls are raced against the signal; a command still running is killed, and a sandbox created too late is removed.
- **A pause keeps memory, processes and the stack.** A pending `await` resolves in the same process after a resume. Open connections don't survive a pause, so nothing may hold one across a wait ([design section 5](../../docs/design.md#5-durability)).
- **The id stays the same** across a pause and resume. A sandbox runs once: resuming one that already runs, or is being resumed, is refused.
- **A pause only resumes on the backend that made it.** Anything else is a `BackendMismatchError`.
- **No network.** A sandbox has loopback and nothing else, on every backend: whatever it needs from outside comes from the host, through `exec` and `writeFile`. Package managers in it restore through a proxy the workflow runtime serves on loopback, which fetches through the gateway ([`@mesh-flow/core`](../core/README.md#packages)).
- **Input is checked** with zod: the specification on `create` and the paused sandbox on `resume`, so a bad specification fails there and not inside a backend.
- **Commands are argv arrays**, never a shell line. A non-zero exit code is a result, not an error.

## Where they differ

- **Timers across a pause.** E2B stops the guest's monotonic clock, so a `setTimeout` inside the sandbox doesn't count paused time. gVisor's does. Wall-clock waits belong in the engine. `Date.now()` is right after a resume everywhere.
- **E2B** builds sandboxes from templates, not images: `templates` maps each image to one, and the template fixes CPUs and memory. A sandbox runs at most `timeout` (a `Duration`, 24 hours by default) before E2B pauses it by itself, which limits what an engine that died leaves running. It builds a Dockerfile as a template itself, which isn't wired in yet: `buildImage` and `importImage` refuse.
- **microsandbox** refuses a full snapshot while it manages a running job, which is why `startInBackground` uses `setsid -f` instead. It builds with `buildImage` in a VM whose connections all go to the build proxy, of a base image from any registry it pulls from, and loads a built archive with its SDK.
- **gVisor** needs Linux and root (`runsc: ['sudo', 'runsc']` otherwise). A pause writes all memory to disk before it returns: under a second on a fast disk, seconds on a slow one. Processes started with `runsc exec` don't survive a checkpoint, only the container's init and its children, so the init is a small shell that starts each `startInBackground` process as its own child. Its options:
  - `directory`: images, bundles, checkpoints and runsc's state. Keep it across restarts.
  - `platform`: runsc's platform, `systrap` by default; `kvm` is faster where `/dev/kvm` exists.

  It pulls images from Docker Hub itself, no Docker needed: each layer is checked against its digest, and the image's `Env` and `WorkingDir` apply; its `USER` only applies to a build's `RUN` steps. Other registries aren't supported yet. The unpacked files belong to the user the engine runs as, so with `sudo runsc` setuid bits are lost; root in the sandbox gets Docker's default capabilities and can still write everywhere.

  It unpacks a built archive as it unpacks a pull. Its sandboxes run with `--network=none` and can't connect to the host's Unix sockets either. The build sandbox of `buildImage` has no network either, but can connect to the host's Unix sockets (`--host-uds=open`), which is how its forwarder reaches the build proxy's socket. The forwarder needs a build of `@mesh-flow/sandbox-image` (`pnpm --filter @mesh-flow/sandbox-image build:forwarder` in a checkout); a published package has it. Its base image comes from Docker Hub, as every gVisor image does.

## Tests

```bash
pnpm --filter @mesh-flow/sandbox test
```

Unit tests (`*.test.mts`) and functional tests (`*.spec.mts`) run anywhere, except the conformance suite below. The gVisor backend runs against a fake `runsc` there, including the checks that `close` finishes while a command or a create never does.

The conformance suite in [`test/conformance`](test/conformance) runs the checks from the pause POCs against real backends: a pending `await` survives a pause in the same process, memory and stack; no host is reachable, but loopback works, which the package proxy needs; `list`, `remove` and `close` leave nothing behind. It needs the backend on the machine, so it only runs when asked:

```bash
MESH_FLOW_SANDBOX_TESTS=gvisor RUNSC="sudo $(command -v runsc)" pnpm --filter @mesh-flow/sandbox test
MESH_FLOW_SANDBOX_TESTS=microsandbox pnpm --filter @mesh-flow/sandbox test
MESH_FLOW_SANDBOX_TESTS=e2b E2B_API_KEY=... MESH_FLOW_E2B_TEMPLATE=... pnpm --filter @mesh-flow/sandbox test
```

The full path to `runsc` matters where sudo has its own `PATH` (`secure_path`), as on NixOS.

CI runs the same suite on every pull request ([`sandbox.yml`](../../.github/workflows/sandbox.yml)): gVisor and microsandbox on Linux, microsandbox on Windows, and E2B on both when the `E2B_API_KEY` secret is set.

## Known gaps

- **The host to sandbox channel** isn't part of this package. The workflow runtime's mailbox is in [`@mesh-flow/engine`](../engine/README.md#the-mailbox), on top of `exec` and `writeFile`; tool calls come with the gateway ([gateway-tool-calls.md](../../docs/plans/gateway-tool-calls.md)).
- **microsandbox on native Windows** passes the conformance suite in CI, but is untried on a developer machine ([open question 12](../../docs/design.md#open-questions)).
- **macOS** is untested: `chooseBackend` picks microsandbox on Apple Silicon with a warning saying so, and throws on an Intel Mac, where microsandbox has no build and gVisor doesn't run.
- **Running agent shell commands as a separate, unprivileged user** ([gateway rule 5](../../docs/plans/gateway-tool-calls.md#rules)) needs a `user` on `exec`. The backends can all do it, but what a user is differs per backend (a name on E2B and microsandbox, a uid for runsc), so it waits for the engine that decides it.
- **DNS is a way out of a microsandbox build.** Its build VM looks names up itself before its connections go to the build proxy, so a `RUN` step can carry data out in a DNS query, even for a name the build's network refuses. A gVisor build sandbox has no DNS, so it doesn't have this gap.
- **An aborted create on E2B** can still make a sandbox, when E2B received the request before the abort. It carries the mesh-flow metadata, so `list` finds it and reconciliation removes it.
- **`create` isn't idempotent**: every call makes a new sandbox. Runs own their sandbox, and reconciliation removes what a crash left behind.
