/** This machine's architecture as the OCI image spec names it: `arm64` on ARM, else `amd64`. */
export function ociArchitecture(): 'arm64' | 'amd64' {
	return process.arch === 'arm64' ? 'arm64' : 'amd64'
}
