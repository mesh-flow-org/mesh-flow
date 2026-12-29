# @mesh-flow/build

Builds a mesh-flow app into a folder the engine can deploy. CI runs it through `mesh-flow build`, and `mesh-flow dev` runs it on every change.

## Install

```bash
pnpm add @mesh-flow/build@alpha
```

The packages are on the `alpha` dist-tag until the first stable release. Update all `@mesh-flow/*`
packages together while on alpha: alphas may break each other. Setting up an app is in
[`@mesh-flow/engine`](../engine/README.md#install-it-in-your-app).

The app is the package whose `main` in `package.json` points at the entry file, the one that exports `defineMeshFlow`. The build:

1. bundles the entry file and everything it imports into one file, `main.mjs`, with [rolldown](https://rolldown.rs), and writes a source map next to it, `main.mjs.map`. The map names each file relative to the repository, and an installed package's files by the package's name (`@mesh-flow/github/dist/github.mjs`). Loops are keyed by their place in the source through this map, so a rebuild that moves the bundle's lines doesn't break a run's resume;
2. leaves out dependencies that ship native code (a node-gyp addon, prebuilt binaries, or platform packages as esbuild has), found also where pnpm keeps them;
3. runs the bundle once in describe mode, on the building machine, from inside the repository so those dependencies load as installed there, and writes what it declares to `mesh-flow.json`. The app exits once it has described itself;
4. packs what the app mounts (`mount` from `@mesh-flow/core`, and imported Markdown files) into `mounts/<hash>/<path in the repository>`, and writes in where each is. The headings of mounted Markdown go in `mounts/<hash>.headings.json`, for `.search`. Paths outside the repository, paths git ignores and paths that aren't there fail the build; see [Mounts and Markdown](../core/README.md#mounts-and-markdown);
5. for a sandbox built from a Dockerfile (`dockerfile` from `@mesh-flow/core`), checks that the Dockerfile keeps to what every sandbox backend builds the same, and packs it into `image/Dockerfile`, with only the files its `COPY` steps take, without what `.dockerignore` leaves out, in `image/context/`. Their hash goes in `mesh-flow.json`, so the engine builds the image again only when they change (see [`@mesh-flow/sandbox-image`](../sandbox-image/README.md));
6. installs the native dependencies next to the bundle with npm, for the sandbox's platform (Linux with glibc), so a Windows or macOS runner builds for the Linux sandbox.

The sandbox then only runs `node main.mjs`: no setup step, no install, and the engine never has to run the app to learn what it declares.

```ts
import { buildApp } from '@mesh-flow/build'

const manifest = await buildApp({
	directory: process.cwd(),
	out: '.mesh-flow/app',
	platform: { os: 'linux', cpu: 'x64' },
	abortSignal: AbortSignal.timeout(5 * 60_000),
})
console.log(manifest.description.triggers)
```

A dependency that compiles its native code when installed can only be built on the sandbox's own platform; the build says so. An import it can't find fails the build, not the run. `out` is emptied first, so it can't be the repository or a folder that holds it.
