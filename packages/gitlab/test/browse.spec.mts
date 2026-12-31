import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { runOnGateway } from '@mesh-flow/connector-test-support'
import { git } from '@mesh-flow/test-support/local-remote'
import { temporaryDirectory } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished, test } from 'vitest'
import { connect } from '../src/connection.mts'
import { gitlabHostTools } from '../src/host/connector.mts'
import { branch, connectedGitlab, projectPath, promptly } from './support/connected-gitlab.mts'
import { fakeGitlab } from './support/fake-gitlab.mts'
import { gitlabGateway } from './support/test-run.mts'

describe('browse', () => {
	test("puts the project's default branch under browsed/, apart from a checkout of it on another branch", async () => {
		// Arrange
		const { gitlab, remote, gateway } = await connectedGitlab()
		await remote.commit(branch, 'feature.txt', 'only on the feature branch\n')

		// Act
		const run = await runOnGateway(gateway, async () => {
			const checkout = await gitlab.checkout({ repository: projectPath, branch })
			const browsed = await gitlab.browse({ repository: projectPath })
			const onCheckout = (await git(checkout.directory, 'branch', '--show-current')).trim()
			const onBrowsed = (await git(browsed.directory, 'branch', '--show-current')).trim()
			const readme = await readFile(path.join(browsed.directory, 'README.md'), 'utf8')
			const browsedFiles = (await git(browsed.directory, 'ls-files')).split('\n').filter(Boolean)
			return { browsed, onCheckout, onBrowsed, readme, browsedFiles }
		})
		const { browsed, onCheckout, onBrowsed, readme, browsedFiles } = await run.result

		// Assert
		expect(browsed).toMatchObject({ site: gitlab.url, name: projectPath, defaultBranch: 'main' })
		expect(browsed.path).toMatch(/^browsed\/127\.0\.0\.1_\d+\/team\/backend\/api$/)
		expect(onBrowsed).toBe('main')
		expect(onCheckout).toBe(branch)
		// A Windows checkout may write the line break as \r\n.
		expect(readme.trimEnd()).toBe('# Example')
		expect(browsedFiles).not.toContain('feature.txt')
	})

	test('reuses the project browsed before in the run, without cloning it again', async () => {
		// Arrange
		const { gitlab, remote, gateway } = await connectedGitlab()

		// Act
		const run = await runOnGateway(gateway, async () => {
			const first = await gitlab.browse({ repository: projectPath })
			await remote.commit('main', 'later.txt', 'pushed after the first look\n')
			const second = await gitlab.browse({ repository: projectPath })
			const files = (await git(second.directory, 'ls-files')).split('\n').filter(Boolean)
			return { first, second, files }
		})
		const { first, second, files } = await run.result

		// Assert
		expect(second.directory).toBe(first.directory)
		expect(files).not.toContain('later.txt')
	})

	test('settles promptly when the run stops while the clone never answers', async () => {
		// Arrange
		const api = await fakeGitlab()
		api.project(projectPath)
		const { url: silent, requested } = await silentServer()
		const gateway = await gitlabGateway(
			gitlabHostTools({ directory: await temporaryDirectory(), remoteUrl: () => `${silent}/${projectPath}.git` }),
			api.url,
		)
		const gitlab = connect({ url: api.url })

		// Act
		const run = await runOnGateway(gateway, () => gitlab.browse({ repository: projectPath }))
		await requested
		const started = performance.now()
		run.controller.abort(new Error('The run stopped.'))
		await run.outcome

		// Assert
		expect(performance.now() - started).toBeLessThan(promptly.to('ms'))
	})
})

/** An HTTP server that takes every request and never answers it, and a promise that resolves on the first request. Closed when the test finishes. */
async function silentServer(): Promise<{ url: string; requested: Promise<undefined> }> {
	const { promise: requested, resolve } = Promise.withResolvers<undefined>()
	const server = createServer(() => {
		resolve(undefined)
	})
	await new Promise<void>((listening) => {
		server.listen(0, '127.0.0.1', listening)
	})
	onTestFinished(
		() =>
			new Promise<void>((closed) => {
				server.close(() => {
					closed()
				})
				server.closeAllConnections()
			}),
	)
	const address = server.address()
	if (address === null || typeof address === 'string') throw new Error('No port.')
	return { url: `http://127.0.0.1:${String(address.port)}`, requested }
}
