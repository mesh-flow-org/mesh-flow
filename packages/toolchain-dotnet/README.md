# `@mesh-flow/toolchain-dotnet`

The .NET toolchain for mesh-flow: tools an agent checks its own work with, checks for `verify` that check it again, and functions for code that set the NuGet sources and move package references. Everything runs in the sandbox with the `dotnet` of the sandbox's image, so the image needs a .NET SDK; NuGet packages come through the runtime's package proxy, when the app's sandbox lists `registries: [nugetOrg]` (see [`@mesh-flow/core`](../core/README.md#packages)). The package ships no agents.

## Install

```bash
pnpm add @mesh-flow/toolchain-dotnet@alpha
```

The packages are on the `alpha` dist-tag until the first stable release. Update all `@mesh-flow/*`
packages together while on alpha: alphas may break each other. Setting up an app is in
[`@mesh-flow/engine`](../engine/README.md#install-it-in-your-app).

## Usage

Everything takes a checkout by where it is on disk, `{ directory }`, which a connector's checkout is, such as a GitLab connection's `checkout` gives:

```ts
// workflows/develop.mts
import { JiraIssueParameters } from '@mesh-flow/atlassian'
import { verify, workflow, type Agent } from '@mesh-flow/core'
import { gitlab } from '@mesh-flow/gitlab'
import { dotnet } from '@mesh-flow/toolchain-dotnet'
import { companyAtlassian } from '../sites/atlassian/hosts.mts'

// The workflow repository's own agent: packages ship none.
declare const developer: Agent

export const develop = workflow('develop', JiraIssueParameters, async ({ parameters }) => {
	await dotnet.requireSdk()
	const story = await companyAtlassian.jira.collect(parameters.key)
	const repository = await gitlab.public.checkout({ repository: 'team/backend/api', branch: `feature/${story.key}` })
	await dotnet.updatePackages(repository, [{ name: 'Team.Contracts', version: '2.4.0' }])
	const dependencies = await dotnet.installDependencies(repository)

	await developer.loop`
		Implement ${story} in ${repository}. ${dependencies}
		Build with ${dotnet.build} and test with ${dotnet.test} until both pass,
		then hand in with ${verify(dotnet.testsPass(repository), dotnet.security(repository))}.
	`
})
```

### Tools for agents

- `dotnet.build` runs `dotnet build` on a directory, or a solution or project in it, and hands back `{ succeeded, errors, warnings }`: each error with its code, file, line and column, once, though MSBuild repeats it per target framework. A failure without an error in MSBuild's form, such as a missing SDK, comes with the end of the output.
- `dotnet.test` runs `dotnet test`, all tests or those a `--filter` expression picks, and hands back the counts and each failed test with its message and stack trace: one that timed out or was aborted too, and each failed row of a data-driven test. The failures are read from a TRX results file per test project rather than from the console, whose form differs per test framework. When the build fails, its errors come back instead.

### Checks for `verify`

- `dotnet.testsPass(repository)` runs every test, and each failed test is a finding; when the build fails, each build error is.
- `dotnet.security(repository)` restores, then lists the packages with a known vulnerability, transitive ones too (`dotnet list package --vulnerable --include-transitive`), and each is a finding with its severity and advisory link. A problem the list reports, such as a source without vulnerability data, and a restore that fails, fail the check: nothing can be told about the packages then, and an agent can't fix the environment.

Both take `{ target }` as a second argument, the solution or project relative to the checkout, for a checkout without one at its root or with more than one there, such as an `.sln` beside its `.slnx`: `dotnet` looks only at the root, and fails on more than one.

```ts
await developer.loop`
	Implement ${story} in ${repository},
	then hand in with ${verify(dotnet.testsPass(repository, { target: 'src/Api.slnx' }))}.
`
```

### Before the work

- `dotnet.sdkInstalled()` resolves to whether `dotnet --list-sdks` lists an SDK in the sandbox. Every tool and check needs one, so check first: on the wrong image they would only fail hours later, when a developer hands in. `dotnet.requireSdk()` fails the run when there's none, in one line.
- `dotnet.installDependencies(repository)` restores the checkout's NuGet packages with `dotnet restore` before a developer starts, so it can build and test from its first step. It resolves to `{ state, detail }`, which renders as `detail` in a prompt: `installed`, `nothing to install` for a checkout without a solution or project at its root, or `failed`. A failed restore isn't the run's end, since a broken reference may be what the work is about: `detail` names the file the output is in, rather than holding it, so the prompt stays the same on a rerun and the loop resumes. It takes `{ target }` as the checks do, and `{ timeout }`, an hour by default, `'indefinite'` for none.

### Packages

`dotnet.updatePackages(repository, packages)` moves each project that references one of `packages` directly to its version, with `dotnet add package`, which writes `Directory.Packages.props` under central package management. A reference already at the version is left alone, so a rerun changes nothing; it resolves to what it changed, `{ project, name, from, to }` each. It takes what a GitLab connection's `publishedPackages` resolves to, and `{ target }` as the checks do.

### Restoring from nuget.org

List `nugetOrg` in the sandbox's `registries`, so `dotnet restore` in the sandbox, which has no network of its own, restores from nuget.org's v3 feed:

```ts
// main.mts
import { allowDebian, defineMeshFlow, dockerfile, userTrigger } from '@mesh-flow/core'
import { allowDotnetInstall, nugetOrg } from '@mesh-flow/toolchain-dotnet'
import { develop } from './workflows/develop.mts'

// The Dockerfile installs the .NET SDK on a Node.js 26 image, with dotnet-install.sh.
export default defineMeshFlow({
	sandbox: dockerfile({
		path: './Dockerfile',
		registries: [nugetOrg],
		build: {
			network: [
				allowDebian,
				allowDotnetInstall,
			],
		},
	}),
	workflows: [
		userTrigger(develop),
	],
})
```

`registries` is for a run's restores. A Dockerfile build reaches only its `build.network`: `allowDotnetInstall` lets it install the SDK with `dotnet-install.sh`, and `allowNuget` lets it restore from nuget.org, such as for `dotnet tool install --global`.

Restore reads below `/v3/`, `/v3-flatcontainer/`, `/v3-vulnerabilities/` and `/v3-index/`; nothing else on `api.nuget.org` is reachable.

### Sources outside the checkout

`dotnet restore` reads the `nuget.config` files at and above the checkout, and the user-level one. A checkout whose root config doesn't name the sources it restores from, such as one whose CI passes `.nuget/nuget.config` with `--configfile`, gets nuget.org's default instead. `dotnet.configureSources` sets them in the sandbox's user-level `NuGet.Config`, so nothing of it ends up in a commit, and every restore sees it: `dotnet.installDependencies`, the implicit restore of a build or test, and an agent's own commands. Call it before the first of those.

With `sources`, the config lists those registries, in order, and only them. Each needs a NuGet URL in its `urls`, as `nugetOrg` and a `codeArtifact` repository from `@mesh-flow/aws` have, and has to be in the sandbox's `registries` too. The config holds no credentials: the run's package proxy fetches the sources, and adds a connector's credential on the host.

```ts
import { codeArtifact } from '@mesh-flow/aws'
import { workflow } from '@mesh-flow/core'
import { dotnet, nugetOrg } from '@mesh-flow/toolchain-dotnet'

const privateRegistry = codeArtifact({
	domain: 'example',
	owner: '123456789012',
	region: 'eu-west-1',
	repository: 'packages',
})

export const develop = workflow('develop', async () => {
	await dotnet.requireSdk()
	await dotnet.configureSources({
		sources: [privateRegistry, nugetOrg],
	})
	// …
})
```

With `configFile`, it copies a config the checkout has, such as the one its CI restores with, so its sources, source mapping and other settings apply as they do there. NuGet reads folders in a config relative to the config itself, so a local feed such as `./packages` or a `globalPackagesFolder` is made absolute in the copy:

```ts
await dotnet.configureSources({
	configFile: path.join(repository.directory, '.nuget', 'nuget.config'),
})
```

Either replaces the user-level config there was, and resolves to its path. A config at or above the checkout still applies on top of it, as NuGet merges them: one with `<clear />` in its `packageSources` drops these.

### Notes

- Build servers and MSBuild node reuse are off: a server that outlives the call holds its output open. Stopping the run kills `dotnet` and everything it started, outright after two seconds, and on Linux and macOS also what outlives `dotnet` itself.
- `dotnet` runs in the same directory take turns, since they share `obj` and `bin`: under `verify(dotnet.testsPass(repository), dotnet.security(repository))`, the test run and the security check's restore and list never run at once. A stopped run is waited for until `dotnet` is gone.
- Test projects on Microsoft.Testing.Platform's own `dotnet test` mode take `--report-trx` rather than `--logger trx`, and aren't read yet.
- A virus scan is planned (issue #31).

## Development

```sh
pnpm --filter @mesh-flow/toolchain-dotnet typecheck
pnpm --filter @mesh-flow/toolchain-dotnet test
pnpm --filter @mesh-flow/toolchain-dotnet build
```

Most tests run against a fake `dotnet`, so they need no .NET SDK. `test/real-sdk.spec.mts` builds and tests a real solution, and runs only where `dotnet` is on the `PATH`.
