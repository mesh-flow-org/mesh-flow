export { build, type BuildResult } from './build/build.mts'
export type { Diagnostic } from './build/diagnostics.mts'
export type { InstallResult, InstallState } from './install-result.mts'
export { installDependencies, type InstallOptions } from './packages/install-dependencies.mts'
export { updatePackages, type PackageUpdate, type PackageVersion } from './packages/update-packages.mts'
export { requireSdk, sdkInstalled } from './sdk-installed.mts'
export { security } from './security/security.mts'
export {
	configureSources,
	type ConfigFileOptions,
	type ConfigureSourcesOptions,
	type SourcesOptions,
} from './sources/configure-sources.mts'
export type { DotnetCheckout, DotnetTargetOptions } from './target.mts'
export type { TestResult } from './test-run/run-tests.mts'
export { test } from './test-run/test.mts'
export { testsPass } from './test-run/tests-pass.mts'
export type { TestFailure } from './test-run/trx.mts'
