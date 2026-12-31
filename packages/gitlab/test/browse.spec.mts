import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { runOnGateway } from '@mesh-flow/connector-test-support'
import { settlesWithin, temporaryDirectory } from '@mesh-flow/test-support'
import { git, hangingRemote } from '@mesh-flow/test-support/local-remote'
import { describe, expect, test } from 'vitest'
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

	test('lets two browses of one project at once share one clone', async () => {
		// Arrange
		const { gitlab, gateway } = await connectedGitlab()

		// Act
		const run = await runOnGateway(gateway, () =>
			Promise.all([gitlab.browse({ repository: projectPath }), gitlab.browse({ repository: projectPath })]),
		)
		const [first, second] = await run.result

		// Assert
		expect(second.directory).toBe(first.directory)
		expect((await git(first.directory, 'branch', '--show-current')).trim()).toBe('main')
	})

	test('clones again over a browse that stopped before it was done', async () => {
		// Arrange
		const { gitlab, gateway } = await connectedGitlab()

		// Act
		const run = await runOnGateway(gateway, async () => {
			const stopped = await gitlab.browse({ repository: projectPath })
			// What a stop between the clone and its last step leaves: no default branch recorded.
			await git(stopped.directory, 'config', '--unset', 'mesh-flow.defaultBranch')
			return gitlab.browse({ repository: projectPath })
		})
		const again = await run.result

		// Assert
		expect(again.defaultBranch).toBe('main')
		expect((await git(again.directory, 'config', '--get', 'mesh-flow.defaultBranch')).trim()).toBe('main')
	})

	test('settles promptly when the run stops while the clone never answers', async () => {
		// Arrange
		const api = await fakeGitlab()
		api.project(projectPath)
		const { promise: requested, resolve } = Promise.withResolvers<undefined>()
		const hanging = await hangingRemote(() => {
			resolve(undefined)
		})
		const gateway = await gitlabGateway(
			gitlabHostTools({ directory: await temporaryDirectory(), remoteUrl: () => `${hanging}/${projectPath}.git` }),
			api.url,
		)
		const gitlab = connect({ url: api.url })

		// Act
		const run = await runOnGateway(gateway, () => gitlab.browse({ repository: projectPath }))
		await requested
		run.controller.abort(new Error('The run stopped.'))

		// Assert
		await settlesWithin(run.outcome, promptly)
	})
})
