# Releasing

Every package in `packages/` is published to npm under `@mesh-flow`, each with its own version.
Examples, POCs and the root stay private. The plan behind this is
[docs/plans/npm-releases.md](docs/plans/npm-releases.md).

| Branch | Workflow | Publishes to |
|---|---|---|
| `main` | release | `alpha` dist-tag, as `1.0.0-alpha.N` |
| any, run by hand with `preview` | release | `preview` dist-tag, as `0.0.0-preview.<run>.<attempt>` |
| any, run by hand | first publish | `alpha` dist-tag, packages that aren't on npm yet |

An app installs on the tag: `pnpm add @mesh-flow/core@alpha`. npm sets `latest` too on a package's
first publish, so `latest` stays at `1.0.0-alpha.0` until the first stable release moves it.

Don't run a preview of a branch that adds a package until that package's first publish is done: a
preview publishes every package, and one without a trusted publisher fails.

## How a release happens

The repository squash-merges, so a pull request's title is the commit on `main`, and it has to be
a conventional commit. Every commit on the branch has to be one too: the husky `commit-msg` hook
checks them locally, and the `pr validate` workflow checks the title and the commits, with
`commitlint.config.mts`. Its bump level, in the job summary, shows what the commits would release,
and the title has to cover it (see [The pull request title](#the-pull-request-title)).

While on alpha, every release is the next `1.0.0-alpha.N`, whatever the type, and breaking changes
need no migration or compatibility code. The types decide whether there is a release at all, and
after 1.0.0 how big it is:

| Title | Release after 1.0.0 |
|---|---|
| `feat: …` | minor |
| `fix: …`, `perf: …` | patch |
| `feat!: …`, or `BREAKING CHANGE:` in the body | major |
| `docs:`, `chore:`, `test:`, `ci:`, `revert:` | none |

Other types (`build`, `refactor`, `style`) fail the title check.

### The pull request title

Pull requests are squash merged, and the title becomes the header of that one commit. So the
title has to cover everything its commits do, or the release and the release notes lose it. The
`pr validate` workflow checks two things (`scripts/title-level.mts`):

- If any commit is breaking (`feat!:` or a `BREAKING CHANGE:` footer), the title needs a `!` too.
  A `BREAKING CHANGE:` footer in the pull request description doesn't count, use the `!`.
- The title's type has to rank at least as high as every commit's: `feat`, then `fix` and `perf`,
  then the rest (`docs`, `chore`, `test`, `ci`, `revert`), which release nothing and rank the same.
  A `docs` pull request with a `feat` commit in it is a `feat` pull request, a `chore` pull request
  with a `docs` commit is fine.

A title that ranks higher than its commits is fine. Merge commits and commits that aren't
conventional (`fixup!`) are skipped.

On every push to `main`, multi-semantic-release looks at each package's commits since its last
release, by the files they touch. A package with a releasable commit gets a version, a git tag
(`@mesh-flow/core@1.0.0-alpha.3`), a GitHub release with notes, and an npm publish.

A release also releases every package that depends on the released one, devDependencies
included, so their ranges take the new version. A fix to a leaf package, such as a connector,
ships alone. A fix to `@mesh-flow/duration`, which nearly everything depends on, re-releases
nearly everything. Sibling ranges publish as caret ranges (`--deps.prefix=^`), so an app keeps one
copy of each package.

### Publish with pnpm, never npm

The release publishes with `pnpm publish`, run by `@semantic-release/exec`.
`@semantic-release/npm` only sets the version. pnpm applies `publishConfig`, which points the
engine's `bin` at `dist/cli.mjs` instead of the workspace's `.mts` stub. Then it hands the tarball
to `npm publish`, so OIDC and provenance work as usual.

A package published with `npm publish` by hand ships a `mesh-flow` command that doesn't run.
`pnpm test:install` checks the packages the way pnpm packs them: it installs them in an app
outside the workspace and builds it.

### The `latest` branch

semantic-release wants at least one branch that isn't a prerelease. The `latest` branch is that
branch: it exists only to pass that check, and nothing is pushed to it. A release on it would be a
stable `1.0.0`, so the release workflow only releases from `main`, also when it's run by hand.
Protect the branch too (Settings > Rules > a ruleset on `latest` that restricts updates), so
nothing can be pushed or merged into it. Create it once, from
`main`:

```sh
git push origin main:refs/heads/latest
```

### The semantic-release patch

`patches/semantic-release@25.patch` is the same patch rooted uses. Squash-merging on a prerelease
branch orphans the commits that git notes point at. semantic-release can then work out a version
it already released, and fail when it creates the tag. The patch skips a tag that already exists.

It is keyed to `semantic-release@^25.0.9`, so a new major fails the install on purpose: check
whether it's still needed before moving the range. multi-semantic-release reads semantic-release's
internals, which semantic-release 26 no longer has, so `pnpm-workspace.yaml` overrides its
semantic-release to ours.

## First publish of all packages

Once, before the first release. Merge nothing that releases (`feat`, `fix`, `perf`) until
the last step is done: a release reaches packages without a trusted publisher and fails for them
(see [A failed release](#a-failed-release)).

1. In the repository's settings, set the default squash merge message to "pull request title" or
   "pull request title and commit details". The release reads the type from the title only, but a
   `BREAKING CHANGE:` footer in a branch commit's message makes the squash a breaking change too.
2. Do steps 3 to 7 of [Adding a package](#adding-a-package) with `./packages/*` as the filter.
3. Only then create the [`latest` branch](#the-latest-branch). Until it exists, every release run
   stops at semantic-release's branch check, before it tags anything. With it and no tags yet, a
   push to `main` would release from every `feat` and `fix` in the history, tag those versions and
   fail to publish them. The first publish's tags are what the releases after it build on.

## Adding a package

Trusted publishing is set per package on npmjs.com, and only on a package that exists. So a new
package is published once with a token, then switched to OIDC. You need to be an owner of the
`mesh-flow` npm organization and an admin of this repository.

1. Scaffold it like the others: `src/_module/<name>.mts`, `exports` with `source`/`types`/`import`,
   `files: ["dist", "README.md"]`, `publishConfig` with the registry, public access and provenance,
   version `1.0.0-alpha.0`, siblings as `workspace:^`. `pnpm lint` checks the manifest.
2. Merge it on its own, with a `chore:` title. It has no trusted publisher yet, so a release of it
   would fail, and a `chore:` merge releases nothing. Do steps 3 to 7 right after: until they are
   done, merge nothing that releases. A release of a package it depends on, such as
   `@mesh-flow/core`, releases it too, and that fails. Make other packages depend on it in a later
   pull request.
3. On npmjs.com: Access Tokens > Generate New Token > Granular Access Token. Read and write, for
   the `@mesh-flow` scope (the package doesn't exist yet, so it can't be picked), expiry 7 days.
4. Actions > first publish > Run workflow, on `main`, with the package's name as the filter (or
   `./packages/*` for all; pnpm skips what is already on npm) and the token as `npm_token`. The
   workflow masks the token before any step can print it. Besides publishing, it tags the
   published versions as released, so the next release builds on them.
5. Check it landed: `npm view @mesh-flow/<name> dist-tags` shows `alpha: 1.0.0-alpha.0`.
6. On `https://www.npmjs.com/package/@mesh-flow/<name>/access`, add a trusted publisher: GitHub
   Actions, owner `mesh-flow-org`, repository `mesh-flow`, workflow `release.yml`, no environment.
7. Delete the token on npmjs.com: Access Tokens > the token > Delete.

From then on the release workflow publishes the package over OIDC.

### From the pull request's branch

To merge a new package together with work that releases, publish it from its branch first. Do
steps 3 to 7 with the branch picked in Run workflow instead of `main`, and skip step 2. From a
branch the workflow publishes but doesn't tag: a tag on the branch's commit isn't in `main`'s
history after the squash merge, and semantic-release only reads tags that are.

Then merge with a `feat:` or `fix:` title. The release on `main` finds no tag for the package,
takes it as never released and publishes `1.0.0-alpha.1`, which doesn't clash with the
`1.0.0-alpha.0` from the branch. It tags that version, and dependents in the same release get
`^1.0.0-alpha.1`.

If the merge releases nothing for the package, it stays untagged, and multi-semantic-release
refuses to release anything that depends on it. Run first publish on `main` with the package's
name before the next release: it publishes nothing, since the version is on npm, and tags it.

## A failed release

semantic-release pushes a package's tag before it publishes it, and packages publish one by one.
When a publish fails (no trusted publisher, npm down), that package has a tag for a version npm
doesn't have. The packages that depend on it did publish, with a range on that version. The next
release takes the tagged package as released and doesn't try it again.

1. Fix the cause, such as a missing trusted publisher.
2. For each tag whose version isn't on npm (`npm view <name>@<version> version` says E404), delete
   the tag and its note on origin:

   ```sh
   git push origin --delete '@mesh-flow/<name>@<version>' 'refs/notes/semantic-release-@mesh-flow/<name>@<version>'
   ```

3. Run the release workflow again (Actions > release > Run workflow, on `main`). It releases those
   packages again, and the packages that depend on them, so their ranges point at published
   versions.

## First stable release

1. In `.releaserc.json`, make `main` a release branch and drop `latest`:
   `"branches": ["main"]`. Delete the `latest` branch.
2. Remove the patch (`pnpm patch-remove "semantic-release@^25.0.9"`) and its entry in
   `pnpm-workspace.yaml`.
3. Deprecate the alphas: `npm deprecate "@mesh-flow/<name>@<1.0.0" "Use a stable release"`.
4. From then on, a breaking change is a major: deprecate first, and remove in the next major.
