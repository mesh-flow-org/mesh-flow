# `@mesh-flow/git`

Git for mesh-flow, on the `git` the machine has. One client per repository; every command on it is a value that runs when awaited, says what it would run, or is tried best-effort. Credentials go through the environment, never through the arguments, and a stop kills git and the helpers it started.

## Install

```bash
pnpm add @mesh-flow/git@alpha
```

The packages are on the `alpha` dist-tag until the first stable release. Update all `@mesh-flow/*`
packages together while on alpha: alphas may break each other. Setting up an app is in
[`@mesh-flow/engine`](../engine/README.md#install-it-in-your-app).

It's what the connectors build on, on the host and in the sandbox alike. Workflow code can use it directly for a checkout the workflow owns.

## Usage

### A client for a repository

```ts
import { gitClient } from '@mesh-flow/git'

const git = gitClient({
	workingDirectory: '/work/app',
	gitConfig: { 'user.name': 'mesh-flow', 'user.email': 'mesh-flow@users.noreply.github.com' },
	abortSignal,
})

await git.fetch('origin', ['main'], { quiet: true })
await git.checkoutOrCreate('fix/7') // from origin/fix/7 when the remote has it, else from origin/<default branch>
await git.add()
await git.commit({ message: 'Fix the login', quiet: true })
const { stdout } = await git.revParse('HEAD')
```

`gitConfig` goes on every command as `-c key=value` and is never written to the repository; `setIdentity` is the one that writes `.git/config`. `abortSignal` is required: aborting it kills whatever command runs, and the call rejects with the signal's reason.

### What a command does depends on how it's used

```ts
await git.push('origin', ['fix/7'], { quiet: true })      // runs; throws on a non-zero exit, naming the command
const asked = await git.showRef('refs/heads/fix/7').run() // runs; hands the exit back: asked.ok, asked.exitCode, asked.stderr
await git.rebaseAbort().attempt()                         // runs; swallows the result and any error, for cleanup
const line = String(git.rebase('origin/main'))            // 'git rebase origin/main', nothing runs
```

The questions a workflow asks are there as functions: `hasReference`, `hasLocalBranch`, `hasRemoteBranch`, `defaultBranch` (what the remote recorded, else `main` or `master`), `currentBranch`, `checkoutOrCreate`, `hasChanges` (staged or not), `dirtyFiles` (`git status --porcelain=v1` entries, paths unquoted), `conflictedFiles`, `discardChanges` (back to HEAD; untracked files stay, a file added since HEAD goes), `setIdentity`.

### A credential, for the host

```ts
import { basicAuthHeaderEnvironment, gitClient } from '@mesh-flow/git'

const git = gitClient({ workingDirectory: clone, environment: basicAuthHeaderEnvironment('x-access-token', token), abortSignal })
await git.fetch('origin', ['+refs/heads/*:refs/heads/*'], { prune: true, quiet: true })
```

With `output`, the client says each command as it starts, as a `$ git ...` line without the `-c` config, and then hands on what git writes, line by line, with its progress lines thinned out to one a second. A host tool passes its context's `log`, so the run's log shows how far a clone or a fetch got; `progress` has `fetch` report that even though git doesn't write to a terminal:

```ts
const git = gitClient({
	workingDirectory: clone,
	environment: basicAuthHeaderEnvironment('x-access-token', token),
	abortSignal,
	output: context.log,
})
await git.fetch('origin', ['+refs/heads/*:refs/heads/*'], { prune: true, progress: true })
```

The header travels as `GIT_CONFIG_*` environment, so it's neither in a process list nor in `.git/config`, and the credential helper is off. Only the host does this: a sandbox never holds a credential ([design section 7](../../docs/design.md#7-credentials-and-the-gateway)).

### Git never asks for a login

Every command runs without a terminal prompt, without `GIT_ASKPASS`, `SSH_ASKPASS` or `core.askPass` (an editor's terminal sets one, and nobody answers it for the engine), and without the user's credential helpers, such as Git Credential Manager. Git's messages are in English whatever the user's language. A helper or askpass a caller really wants goes in `gitConfig`, which comes after these. This holds for HTTPS remotes: ssh's own questions, such as whether to trust a host key, are ssh's.

So a refused login fails the command at once. `remoteRefused(result)` says whether a remote refused the login or the repository, and `commandFailed` gives the error an awaited command would have thrown, to keep as the cause:

```ts
import { commandFailed, remoteRefused, type GitClient } from '@mesh-flow/git'

declare const git: GitClient

const mirrorFetch = git.fetch('origin', ['+refs/heads/*:refs/heads/*'], { prune: true })
const result = await mirrorFetch.run()
if (remoteRefused(result)) {
	throw new Error('The code host refused the token: check that it can read the repository.', {
		cause: commandFailed(mirrorFetch.commandArguments, result),
	})
}
```

### The commands

`commands` holds the arguments of every command the client knows, and `formatCommand` renders arguments as a shell line. A new command goes in `commands` once, and the client has it. `rawGit` is every command rendered without a client: `rawGit.rebase('origin/main')` is `'git rebase origin/main'`, for a prompt written where no checkout is at hand.

## Development

```sh
pnpm --filter @mesh-flow/git typecheck
pnpm --filter @mesh-flow/git test
pnpm --filter @mesh-flow/git build
```

The tests need `git` on the machine. They cover the stop: a fetch from a server that never answers settles within seconds of the abort.

On Linux and macOS git runs in a process group of its own, so a stop reaches the helpers it started. The other side of that: a process that ends without aborting the signal, such as one that crashes, leaves a running git going until it finishes. Abort the signal on shutdown.

### A read-only git tool for agents

Agents get no shell by default. `readOnlyGit`, from `@mesh-flow/git/agent-tool`, lets one see a checkout's state anyway: `status`, `diff`, `log`, `show` and `blame`, with their arguments. Code commits and pushes, through the connector.

```ts
import { succeed } from '@mesh-flow/core'
import { readOnlyGit } from '@mesh-flow/git/agent-tool'
import { reviewer } from './agents.mts'

await reviewer.loop`
	Review the change in ${repository}. See what changed with ${readOnlyGit}.
	When you're done, ${succeed()}.
`
```

- `repository` is the checkout's absolute path, as a prompt names it.
- Nothing it runs changes the repository, and it doesn't run programs the repository's config names: `core.fsmonitor` and `diff.external` are off, diffs run with `--no-ext-diff --no-textconv`, and `--output`, `--ext-diff`, `--textconv`, `--exec` and `--upload-pack` are refused.
- A non-zero exit is a result with its exit code. The output is cut to its first 2000 lines or 50 KB; inside a run, `fullOutput` is then a workspace file with all of it.
