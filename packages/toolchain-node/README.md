# `@mesh-flow/toolchain-node`

The Node.js toolchain for mesh-flow: package scripts, such as the tests, for agents and for `verify`, dependency installs and an npm check for workflow code, and the npm registry for the sandbox's `registries`, so `npm ci`, `pnpm install` and `bun install` restore in a sandbox that has no network of its own. The package ships no agents.

## Install

```bash
pnpm add @mesh-flow/toolchain-node@alpha
```

The packages are on the `alpha` dist-tag until the first stable release. Update all `@mesh-flow/*`
packages together while on alpha: alphas may break each other. Setting up an app is in
[`@mesh-flow/engine`](../engine/README.md#install-it-in-your-app).

## Usage

### Before the work

Everything takes a checkout by where it is on disk, `{ directory }`, which a connector's checkout is, such as `github.checkout`'s:

```ts
// workflows/fix-issue.mts
import { workflow, type Agent } from '@mesh-flow/core'
import { github, IssueParameters } from '@mesh-flow/github'
import { node } from '@mesh-flow/toolchain-node'

// The workflow repository's own agent: packages ship none.
declare const developer: Agent

export const fixIssue = workflow('fix-issue', IssueParameters, async ({ parameters }) => {
	await node.requireSdk()
	const issue = await github.collect(parameters.issue)
	const repository = await github.checkout({ repository: issue.repository, branch: `fix/${String(issue.number)}` })
	const dependencies = await node.installDependencies(repository)

	await developer.loop`
		Fix ${issue} in ${repository}.
		${dependencies}
	`
})
```

- `node.sdkInstalled()` resolves to whether `npm --version` runs in the sandbox. Node.js itself always does, since workflow code runs on it, but an image can leave npm out. `node.requireSdk()` fails the run when it doesn't, in one line.
- `node.installDependencies(repository)` installs as the checkout's lockfile says: `npm ci` for `package-lock.json`, pnpm for `pnpm-lock.yaml` at the version `packageManager` names (through `npm exec`, since Node.js ships no corepack from v25 on), and `npm install` without writing a lockfile when there is none. A `yarn.lock` or a bun lockfile is `not handled`.
- It resolves to `{ state, detail }`, which renders as `detail` in a prompt: `installed`, `nothing to install` without a `package.json`, `not handled` or `failed`. A failed install isn't the run's end, since a broken lockfile may be what the issue is about: `detail` names the file npm's output is in, rather than holding it, so the prompt stays the same on a rerun and the loop resumes.
- `{ timeout }` stops an install whose lifecycle script hangs, as a failed one: an hour by default, `'indefinite'` for none. A stop, or the timeout, also stops what the install's scripts started.
- The checkout is expected to ignore `node_modules`, since a push commits every change.
- `{ project }` installs a `package.json` that isn't at the checkout's root, such as `{ project: 'app' }` for one in `app/`. Without it, a checkout with none at its root has `nothing to install`.

### Running the tests

`node.runScript` is a tool for the agent: it runs a script of a `package.json`, such as `test`, `lint` or `typecheck`, with the project's package manager, so the agent doesn't have to find pnpm itself. `node.scriptPasses` is a check for `verify`, which runs the script again when the agent hands in:

```ts
import { verify, workflow, type Agent } from '@mesh-flow/core'
import { github, IssueParameters } from '@mesh-flow/github'
import { node } from '@mesh-flow/toolchain-node'

declare const developer: Agent

export const fixIssue = workflow('fix-issue', IssueParameters, async ({ parameters }) => {
	const issue = await github.collect(parameters.issue)
	const repository = await github.checkout({ repository: issue.repository, branch: `fix/${String(issue.number)}` })
	const dependencies = await node.installDependencies(repository)

	await developer.loop`
		Fix ${issue} in ${repository}. Run its tests with ${node.runScript} as you go.
		${dependencies}
		Hand in with ${verify(
			node.scriptPasses(repository, 'lint'),
			node.scriptPasses(repository, 'test'),
		)}.
	`
})
```

- Both run pnpm for a pnpm lockfile, at the version `packageManager` names, through `npm exec`, and `npm run` otherwise. pnpm is on the script's `PATH` too, for a script that calls it.
- They run with `CI=true`, so a test runner such as vitest or jest runs once rather than watching.
- A script the project doesn't have fails, and says which scripts it does have: a check for a missing script doesn't pass.
- The result, and a check's finding, hold the last 100 lines of the output, where test runners and linters sum up.
- `node.scriptPasses(repository, 'test', { project: 'app' })` runs the script of a `package.json` in `app/`. The agent passes the tool the absolute path of the directory the `package.json` is in.

### Restoring from the npm registry

List `npmRegistry` in the sandbox's `registries`:

```ts
// main.mts
import { defineMeshFlow, image, userTrigger } from '@mesh-flow/core'
import { npmRegistry } from '@mesh-flow/toolchain-node'
import { fixIssue } from './workflows/fix-issue.mts'

export default defineMeshFlow({
	sandbox: image({
		name: 'node:26-slim',
		registries: [npmRegistry],
	}),
	workflows: [
		userTrigger(fixIssue),
	],
})
```

- Every fetch goes through the run's package proxy and the gateway, which fetches it on the host (see [`@mesh-flow/core`](../core/README.md#packages)). Nothing in a checkout changes: the package managers ask for `registry.npmjs.org` as they always do.
- Package documents and tarballs are reachable. `/-/`, the registry's own API (search, audit, users), isn't: restore doesn't need it, so `npm audit` doesn't work in the sandbox.
- Only reads go through: the proxy refuses anything but a `GET`, so nothing can publish.
- Yarn asks for `registry.yarnpkg.com` by default, and its lockfiles name it, so it isn't served by `npmRegistry`.
- A sandbox built from a Dockerfile reaches the registry in its build only through its `build.network`: `allowNpm` there lets a `RUN npm install --global` install a tool.

```ts
// main.mts
import { allowDebian, defineMeshFlow, dockerfile, userTrigger } from '@mesh-flow/core'
import { allowNpm } from '@mesh-flow/toolchain-node'
import { develop } from './workflows/develop.mts'

// The Dockerfile installs a tool with `RUN npm install --global`.
export default defineMeshFlow({
	sandbox: dockerfile({
		path: './Dockerfile',
		build: {
			network: [
				allowDebian,
				allowNpm,
			],
		},
	}),
	workflows: [
		userTrigger(develop),
	],
})
```

### Registries outside the checkout

A checkout whose `.npmrc` doesn't name the registry its packages come from, such as a private scope, installs them from the npm registry instead. `node.configureRegistries` sets the registries in the sandbox's user-level `.npmrc` (the one `npm_config_userconfig` names, or `~/.npmrc`), so nothing of it ends up in a commit, and npm, pnpm through it, and an agent's own commands all read it. Call it before `node.installDependencies`.

```ts
import { codeArtifact } from '@mesh-flow/aws'
import { workflow } from '@mesh-flow/core'
import { node, npmRegistry } from '@mesh-flow/toolchain-node'

const privateRegistry = codeArtifact({
	domain: 'example',
	owner: '123456789012',
	region: 'eu-west-1',
	repository: 'packages',
})

export const fixIssue = workflow('fix-issue', async () => {
	await node.requireSdk()
	await node.configureRegistries({
		default: npmRegistry,
		scopes: {
			'@example': privateRegistry,
		},
	})
	// …
})
```

- `default` is the registry for every package without a scope of its own, npm's own default when left out; `scopes` names one for each scope. Each needs an npm URL in its `urls`, as `npmRegistry` and a `codeArtifact` repository have, and has to be in the sandbox's `registries` too.
- The config holds no credentials: the run's package proxy fetches the packages, and adds a connector's credential on the host.
- It replaces the user-level `.npmrc` there was, and resolves to its path. A checkout's own `.npmrc` still wins where it names a registry too.

Code fetches from it with `fetchPackage` from `@mesh-flow/core`:

```ts
import { fetchPackage, workflow } from '@mesh-flow/core'
import { npmRegistry } from '@mesh-flow/toolchain-node'
import { z } from 'zod'

/** The part of an abbreviated npm package document this workflow reads. */
const PackageDocument = z.object({ versions: z.record(z.string(), z.unknown()) })

export const zodVersions = workflow('zod-versions', async ({ abortSignal }) => {
	const request = {
		registry: npmRegistry,
		path: '/zod',
		accept: 'application/vnd.npm.install-v1+json',
	}
	const document = await fetchPackage(request, abortSignal)
	const { versions } = PackageDocument.parse(JSON.parse(document.body.toString('utf8')))
	return Object.keys(versions)
})
```

## Development

```sh
pnpm --filter @mesh-flow/toolchain-node typecheck
pnpm --filter @mesh-flow/toolchain-node test
pnpm --filter @mesh-flow/toolchain-node build
```
