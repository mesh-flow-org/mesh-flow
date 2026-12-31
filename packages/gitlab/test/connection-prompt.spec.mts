import { silentChannel } from '@mesh-flow/connector-test-support'
import { agent, runWorkflow, workflow, type Agent } from '@mesh-flow/core'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { scriptedModel, says, textOf, type ModelRequest } from '@mesh-flow/test-support/scripted-model'
import { describe, expect } from 'vitest'
import { connect } from '../src/connection.mts'

/** Runs one loop of an agent on a model that answers at once, and gives back the first request the model got. */
async function firstRequestOf(abortSignal: AbortSignal, template: (planner: Agent) => Promise<unknown>) {
	const model = scriptedModel([says('Done.')])
	const planner = agent({ model: model.id })
	const outcome = await runWorkflow(
		workflow('research', async () => {
			await template(planner)
		}),
		{
			channel: silentChannel,
			abortSignal,
			workspace: await temporaryDirectory(),
			models: model.models,
		},
	)
	return { outcome, request: model.requests[0] }
}

/** The GitLab tools a request offered the model, by name. */
function gitlabToolsOf(request: ModelRequest | undefined): string[] {
	const added = (request?.messages ?? []).flatMap((message) => ('toolsAdded' in message ? (message.toolsAdded ?? []) : []))
	return added.map((tool) => tool.name).filter((name) => name.startsWith('gitlab'))
}

describe('a connection in a prompt', () => {
	test('gives the loop the GitLab tools for reading, and names what each is for', async ({ abortSignal }) => {
		// Arrange
		const companyGitlab = connect({ url: 'https://gitlab.example.com' })

		// Act
		const { outcome, request } = await firstRequestOf(abortSignal, (planner) => planner.loop`Do preliminary research in ${companyGitlab}.`)

		// Assert
		expect(outcome.status).toBe('succeeded')
		expect(gitlabToolsOf(request)).toEqual(['gitlabSearchRepositories', 'gitlabSearchCode', 'gitlabBrowse'])
		expect(textOf(request)).toContain(
			'Do preliminary research in the GitLab at https://gitlab.example.com, where `gitlabSearchRepositories` finds projects, ' +
				"`gitlabSearchCode` searches their code and `gitlabBrowse` puts a project's code in the workspace to read.",
		)
	})

	test('takes one of its tools named on its own as well, once', async ({ abortSignal }) => {
		// Arrange
		const companyGitlab = connect({ url: 'https://gitlab.example.com' })

		// Act
		const { outcome, request } = await firstRequestOf(
			abortSignal,
			(planner) => planner.loop`Do preliminary research in ${companyGitlab}. Read every project you name with ${companyGitlab.browse}.`,
		)

		// Assert
		expect(outcome.status).toBe('succeeded')
		expect(gitlabToolsOf(request)).toEqual(['gitlabSearchRepositories', 'gitlabSearchCode', 'gitlabBrowse'])
	})
})
