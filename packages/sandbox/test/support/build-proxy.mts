import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { internetOnly, startBuildProxy, type BuildProxy } from '@mesh-flow/sandbox-image'
import { onTestFinished } from 'vitest'

/**
 * A build proxy for one test, which lets a build reach the internet only, and is closed and removed
 * when the test ends. Its folder is right in the system's temporary folder: a Unix socket's path
 * has to be short.
 */
export async function testBuildProxy(log: (line: string) => void = () => undefined): Promise<BuildProxy> {
	const folder = await mkdtemp(path.join(tmpdir(), 'mesh-flow-proxy-'))
	const proxy = await startBuildProxy({ folder, check: internetOnly, log, abortSignal: new AbortController().signal })
	onTestFinished(async () => {
		await proxy.close()
		await rm(folder, { recursive: true, force: true })
	})
	return proxy
}
