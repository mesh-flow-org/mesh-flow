import { agent, runWorkflow, workflow, type RunChannel } from '@mesh-flow/core'
import { temporaryDirectory } from '@mesh-flow/test-support'
import { scriptedModel, says, textOf } from '@mesh-flow/test-support/scripted-model'
import { describe, expect, onTestFinished, test } from 'vitest'
import { connect } from '../src/connection.mts'

/** A channel that keeps nothing and answers no request: these loops ask no person anything. */
const silentChannel: RunChannel = {
	send: () => undefined,
	answer: (_requestId, abortSignal) =>
		new Promise((_resolve, reject) => {
			abortSignal.addEventListener('abort', () => {
				reject(abortSignal.reason)
			})
		}),
}

/** Runs one loop of an agent on a model that answers at once, and gives back the first request the model got. */
async function firstRequestOf(template: (planner: ReturnType<typeof agent>) => Promise<unknown>) {
	const model = scriptedModel([says('Done.')])
	const planner = agent({ model: model.id })
	const controller = new AbortController()
	onTestFinished(() => {
		controller.abort(new Error('The test finished.'))
	})
	const outcome = await runWorkflow(
		workflow('research', async () => {
			await template(planner)
		}),
		{
			channel: silentChannel,
			abortSignal: controller.signal,
			workspace: await temporaryDirectory(),
			models: model.models,
		},
	)
	return { outcome, request: model.requests[0] }
}

/** The GitLab tools a request offered the model, by name. */
function gitlabToolsOf(request: Parameters<typeof textOf>[0]): string[] {
	const added = (request?.messages ?? []).flatMap((message) => ('toolsAdded' in message ? (message.toolsAdded ?? []) : []))
	return added.map((tool) => tool.name).filter((name) => name.startsWith('gitlab'))
}

describe('a connection in a prompt', () => {
	test('gives the loop the GitLab tools for reading, and names what each is for', async () => {
		// Arrange
		const companyGitlab = connect({ url: 'https://gitlab.example.com' })

		// Act
		const { outcome, request } = await firstRequestOf((planner) => planner.loop`Do preliminary research in ${companyGitlab}.`)

		// Assert
		expect(outcome.status).toBe('succeeded')
		expect(gitlabToolsOf(request)).toEqual(['gitlabSearchRepositories', 'gitlabSearchCode', 'gitlabBrowse'])
		expect(textOf(request)).toContain(
			'Do preliminary research in the GitLab at https://gitlab.example.com, where `gitlabSearchRepositories` finds projects, ' +
				"`gitlabSearchCode` searches their code and `gitlabBrowse` puts a project's code in the workspace to read.",
		)
	})

	test('takes one of its tools named on its own as well, once', async () => {
		// Arrange
		const companyGitlab = connect({ url: 'https://gitlab.example.com' })

		// Act
		const { outcome, request } = await firstRequestOf(
			(planner) => planner.loop`Do preliminary research in ${companyGitlab}. Read every project you name with ${companyGitlab.browse}.`,
		)

		// Assert
		expect(outcome.status).toBe('succeeded')
		expect(gitlabToolsOf(request)).toEqual(['gitlabSearchRepositories', 'gitlabSearchCode', 'gitlabBrowse'])
	})
})
