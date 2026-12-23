import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'

/** The parts of `package.json` this package reads. */
const PackageJson = z.object({
	packageManager: z.string().optional(),
	scripts: z.record(z.string(), z.string()).optional(),
})

/** The parts of `package.json` this package reads. */
export type PackageJson = z.infer<typeof PackageJson>

/**
 * The project's `package.json`, or `undefined` when it has none. One that doesn't parse reads as
 * empty: the command it was read for fails on it, and says so.
 */
export async function packageJsonOf(directory: string): Promise<PackageJson | undefined> {
	const file = path.join(directory, 'package.json')
	if (!(await exists(file))) return undefined
	try {
		return PackageJson.safeParse(JSON.parse(await readFile(file, 'utf8'))).data ?? {}
	} catch {
		return {}
	}
}

/** Whether a file is there. */
export function exists(file: string): Promise<boolean> {
	return stat(file).then(
		() => true,
		() => false,
	)
}
