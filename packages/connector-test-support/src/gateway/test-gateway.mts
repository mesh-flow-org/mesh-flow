import path from 'node:path'
import { keyFile, openCredentialStore, openGateway, type Gateway, type HostTool } from '@mesh-flow/gateway'
import { temporaryDirectory } from '@mesh-flow/test-support'

/** A gateway in a fresh directory with `tools`, and the `settings` in its credential store by name, such as a connector's token. */
export async function testGateway(tools: readonly HostTool[], settings: Readonly<Record<string, string>> = {}): Promise<Gateway> {
	const home = await temporaryDirectory()
	const credentials = openCredentialStore(path.join(home, 'credentials.json'), keyFile(path.join(home, 'store.key')))
	for (const [name, value] of Object.entries(settings)) await credentials.set(name, value, new AbortController().signal)
	return openGateway({ home, credentials, tools })
}
