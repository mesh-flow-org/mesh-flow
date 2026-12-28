/** How much of a failed build command's output its error carries. */
const failedOutputLines = 30

/** Why a command in a build failed: its exit code and the end of what it wrote. */
export function failedCommandMessage(exitCode: number, written: string): string {
	const end = written.trimEnd().split('\n').slice(-failedOutputLines).join('\n')
	return `it exited with ${String(exitCode)}${end === '' ? '.' : `:\n${end}`}`
}
