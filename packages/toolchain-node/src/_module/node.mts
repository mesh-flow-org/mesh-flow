/**
 * The Node.js toolchain, as workflow code uses it: a tool for agents to check their own work (`node.runScript`), a
 * check for `verify` that checks it again (`node.scriptPasses`), functions for code (`node.configureRegistries`,
 * `node.installDependencies`, `node.requireSdk`, `node.sdkInstalled`) and the npm registry (`npmRegistry`) for the
 * sandbox's `registries`.
 * Everything runs in the sandbox, with the npm of the sandbox's image; the package ships no agents.
 *
 * @module
 */
export { allowNpm } from '../allow-npm.mts'
export * as node from '../node.mts'
export { npmRegistry } from '../npm-registry.mts'
