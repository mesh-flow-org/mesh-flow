// Builds the forwarder for every architecture a sandbox image can have, as a static Linux binary.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { forwarderArchitectures, forwarderBinary } from '../src/forwarder.mts'

const execFileAsync = promisify(execFile)
const forwarderSource = new URL('../forwarder/', import.meta.url)

for (const architecture of forwarderArchitectures) {
	const binary = forwarderBinary(architecture)
	// -trimpath leaves this machine's paths out and -buildvcs=false the commit, so a build is the same
	// on every machine; -s -w leave out the symbol table and debug information, for a smaller binary.
	await execFileAsync('go', ['build', '-trimpath', '-buildvcs=false', '-ldflags=-s -w', '-o', binary, '.'], {
		cwd: forwarderSource,
		env: { ...process.env, CGO_ENABLED: '0', GOOS: 'linux', GOARCH: architecture },
	})
	console.log(`Built ${binary}`)
}
