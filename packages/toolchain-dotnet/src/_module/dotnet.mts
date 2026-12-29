/**
 * The .NET toolchain, as workflow code uses it: tools for agents to check their own work
 * (`dotnet.build`, `dotnet.test`), checks for `verify` that check it again (`dotnet.testsPass`,
 * `dotnet.security`), and functions for code (`dotnet.configureSources`, `dotnet.installDependencies`, `dotnet.requireSdk`,
 * `dotnet.sdkInstalled`, `dotnet.updatePackages`). Everything runs in the sandbox, with the SDK of the sandbox's image;
 * the package ships no agents.
 *
 * @module
 */
export { allowDotnetInstall } from '../allow-dotnet-install.mts'
export { allowNuget } from '../allow-nuget.mts'
export * as dotnet from '../dotnet.mts'
export { nugetOrg } from '../nuget-org.mts'
