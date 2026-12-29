import { anyHost, internetOnly, startBuildProxy, type BuildProxy } from '@mesh-flow/sandbox-image'
import { onTestFinished } from 'vitest'

/** A build proxy for one test, which lets a build reach any name on the internet, and nothing local, and is closed when the test ends. */
export async function testBuildProxy(abortSignal: AbortSignal, log: (line: string) => void = () => undefined): Promise<BuildProxy> {
	const proxy = await startBuildProxy({ checkHost: anyHost, checkDestination: internetOnly, log, abortSignal })
	onTestFinished(() => proxy.close())
	return proxy
}
