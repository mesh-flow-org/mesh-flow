import { readFile } from 'node:fs/promises'
import { readDockerfile, type Dockerfile } from '@mesh-flow/sandbox-image'

/** The Dockerfile at `file`, or an error with every line outside the subset. */
export async function readDockerfileAt(file: string, abortSignal: AbortSignal): Promise<Dockerfile> {
	const reading = readDockerfile(await readFile(file, { encoding: 'utf8', signal: abortSignal }))
	if (!reading.success) throw new Error(`The app's Dockerfile can't be built:\n${reading.problems.join('\n')}`)
	return reading.dockerfile
}
