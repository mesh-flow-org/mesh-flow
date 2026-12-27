import { mkdir, mkdtemp } from 'node:fs/promises'
import path from 'node:path'
import { expect } from 'vitest'
import { temporaryRoot } from './temporary-root.mts'

/** A test file's name without its `.test.mts` or `.spec.mts`, as its folder in the temporary root. */
function testFileFolder(testPath: string | undefined): string {
	if (testPath === undefined) return 'outside-a-test-file'
	return path.basename(testPath).replace(/\.(test|spec)\.mts$/, '')
}

/**
 * A fresh, empty directory for the running test, in a folder named after its test file.
 *
 * The directory stays until the test run ends, when the global setup removes the whole run's
 * root at once. So a test that fails leaves its files to look at while the run is still going, and
 * a test doesn't wait for its directories to be removed.
 *
 * @example
 * test('keeps the run after a restart', async () => {
 * 	// Arrange
 * 	const home = await temporaryDirectory()
 * 	…
 * })
 */
export async function temporaryDirectory(): Promise<string> {
	const folder = path.join(temporaryRoot(), testFileFolder(expect.getState().testPath))
	await mkdir(folder, { recursive: true })
	return mkdtemp(folder + path.sep)
}
