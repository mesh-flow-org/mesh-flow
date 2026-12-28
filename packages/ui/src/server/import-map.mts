import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

/** The built page's import map, which `app/plugins/shared-modules.mts` writes. */
const importMap = /<script type="importmap">(?<map>[^<]*)<\/script>/

/**
 * The Content-Security-Policy source that allows the import map of the page in `assets`, and no
 * other inline script. `undefined` for a page without one.
 */
export async function importMapSource(assets: string, abortSignal: AbortSignal): Promise<string | undefined> {
	const page = await readFile(path.join(assets, 'index.html'), { encoding: 'utf8', signal: abortSignal })
	const map = importMap.exec(page)?.groups?.['map']
	return map === undefined ? undefined : `'sha256-${createHash('sha256').update(map).digest('base64')}'`
}
