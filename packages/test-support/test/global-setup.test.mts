import { access, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import type { TestProject } from 'vitest/node'
import setup from '../src/_module/global-setup.mts'

/** A stand-in for vitest's project that keeps what the setup provides. */
function providingProject() {
	const provided = new Map<string, unknown>()
	const project: Pick<TestProject, 'provide'> = {
		provide: (key, value) => {
			provided.set(key, value)
		},
	}
	return { project, provided }
}

describe('the global setup', () => {
	test('provides a root, and removes it with everything in it at teardown', async () => {
		// Arrange
		const { project, provided } = providingProject()
		const teardown = await setup(project)
		const root = provided.get('temporaryRoot')
		if (typeof root !== 'string') throw new TypeError('The setup provided no root.')
		await writeFile(path.join(root, 'left-behind.txt'), 'by a test')

		// Act
		await teardown()

		// Assert
		await expect(access(root)).rejects.toThrow(/ENOENT/)
	})
})
