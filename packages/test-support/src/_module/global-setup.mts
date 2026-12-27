import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { TestProject } from 'vitest/node'

/**
 * vitest's global setup for a package's tests: makes the one directory this test run's temporary
 * directories go in, and removes it with all of them once the run ends.
 *
 * The root's name stays short, as do the folders in it: an engine's home holds its control socket,
 * and a socket's path may be no longer than about 100 characters.
 */
export default async function setup(project: Pick<TestProject, 'provide'>): Promise<() => Promise<void>> {
	const root = await mkdtemp(path.join(tmpdir(), 'mesh-flow-test-'))
	project.provide('temporaryRoot', root)
	return () => rm(root, { recursive: true, force: true, maxRetries: 5 })
}
