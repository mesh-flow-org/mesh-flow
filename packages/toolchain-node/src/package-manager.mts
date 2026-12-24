import path from 'node:path'
import { exists, type PackageJson } from './package-json.mts'

/** A command, such as `npm ci`. */
export type Command = readonly [string, ...string[]]

/** A `packageManager` field that names pnpm, such as `pnpm@10.28.0+sha512.…`: the version, without the hash. */
const pnpmVersion = /^pnpm@([^+]+)/

/** Whether the project is a pnpm one: it has a pnpm lockfile. */
export function usesPnpm(directory: string): Promise<boolean> {
	return exists(path.join(directory, 'pnpm-lock.yaml'))
}

/**
 * pnpm with these arguments, at the version `packageManager` names, or the latest. It comes from
 * the npm registry through `npm exec`: Node.js ships no corepack from v25 on. The scripts it runs
 * find `pnpm` on their `PATH` too.
 */
export function pnpm(packageJson: PackageJson, ...pnpmArguments: string[]): Command {
	const version = pnpmVersion.exec(packageJson.packageManager ?? '')?.[1]
	const pnpmPackage = version === undefined ? 'pnpm' : `pnpm@${version}`
	return ['npm', 'exec', '--yes', `--package=${pnpmPackage}`, '--', 'pnpm', ...pnpmArguments]
}
