import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { runOnGateway, testGateway } from '@mesh-flow/connector-test-support'
import { temporaryDirectory } from '@mesh-flow/test-support'
import { localRemote } from '@mesh-flow/test-support/local-remote'
import { describe, expect, test } from 'vitest'
import { connect } from '../src/connection.mts'
import { gitlabHostTools } from '../src/host/connector.mts'
import { tokenCredentialOf } from '../src/host/site-access.mts'
import { branch, changeLogin, firstMergeRequest, projectPath, sameSite } from './support/connected-gitlab.mts'
import { fakeGitlab } from './support/fake-gitlab.mts'

/** The remote of `site`, which a test that calls for another got wrong. */
function remoteOf<Remote>(remotes: ReadonlyMap<string, Remote>, site: string): Remote {
	const remote = remotes.get(site)
	if (remote === undefined) throw new Error(`The test has no remote for ${site}.`)
	return remote
}

/** The token of the first GitLab, and of the second. */
const firstToken = 'glpat-first'
const secondToken = 'glpat-second'

/** Two fake GitLabs, each with a project at {@link projectPath} and a local remote of its own, on one gateway with a token for each. */
async function twoGitlabs() {
	const [firstApi, secondApi] = await Promise.all([fakeGitlab(), fakeGitlab()])
	const [firstRemote, secondRemote] = await Promise.all([localRemote(), localRemote()])
	const first = connect({ url: firstApi.url })
	const second = connect({ url: secondApi.url })
	const remotes = new Map([
		[first.url, firstRemote],
		[second.url, secondRemote],
	])
	const tools = gitlabHostTools({
		directory: await temporaryDirectory(),
		remoteUrl: (site) => remoteOf(remotes, site).url,
	})
	const gateway = await testGateway(tools, {
		[tokenCredentialOf(first.url)]: firstToken,
		[tokenCredentialOf(second.url)]: secondToken,
	})
	firstApi.project(projectPath)
	secondApi.project(projectPath)
	return { first, second, firstApi, secondApi, firstRemote, secondRemote, gateway }
}

describe('several GitLabs in one workflow', () => {
	test('keeps a project of the same path on two GitLabs apart: its checkout, its clone and its token', async () => {
		// Arrange
		const { first, second, firstApi, secondApi, firstRemote, secondRemote, gateway } = await twoGitlabs()
		await secondRemote.commit('main', 'second.txt', 'only on the second GitLab\n')

		// Act
		const run = await runOnGateway(gateway, async () => {
			const onFirst = await first.checkout({ repository: projectPath, branch })
			const onSecond = await second.checkout({ repository: projectPath, branch })
			await changeLogin(onFirst, 'SameSite=None\n')
			const opened = await first.openMergeRequest(onFirst, sameSite)
			const found = await second.searchRepositories({ query: 'api' })
			return { onFirst, onSecond, opened, found }
		})
		const { onFirst, onSecond, opened, found } = await run.result

		// Assert
		expect(onFirst.directory).not.toBe(onSecond.directory)
		expect(onFirst.path).toMatch(/^repositories\/127\.0\.0\.1_\d+\/team\/backend\/api$/)
		expect(opened).toMatchObject({ site: first.url, number: firstMergeRequest })
		expect(found.repositories.map((project) => project.repository)).toEqual([projectPath])
		// A Windows checkout may write the line break as \r\n.
		expect((await readFile(path.join(onSecond.directory, 'second.txt'), 'utf8')).trimEnd()).toBe('only on the second GitLab')
		expect(await firstRemote.files(branch)).toContain('login.txt')
		expect(await firstRemote.files(branch)).not.toContain('second.txt')
		expect(firstApi.tokens).toEqual(new Set([firstToken]))
		expect(secondApi.tokens).toEqual(new Set([secondToken]))
	})

	test('refuses a checkout or a merge request of one GitLab on the connection of another', async () => {
		// Arrange
		const { first, second, gateway } = await twoGitlabs()

		// Act
		const run = await runOnGateway(gateway, async () => {
			const repository = await first.checkout({ repository: projectPath, branch })
			const pushOnOther = () => second.push(repository)
			const readOnOther = () => second.mergeRequest({ site: first.url, repository: projectPath, number: firstMergeRequest })
			return { pushOnOther, readOnOther }
		})
		const { pushOnOther, readOnOther } = await run.result

		// Assert
		expect(pushOnOther).toThrow(`is on the GitLab at ${first.url}, not on ${second.url}`)
		expect(readOnOther).toThrow(`is on the GitLab at ${first.url}, not on ${second.url}`)
	})
})
