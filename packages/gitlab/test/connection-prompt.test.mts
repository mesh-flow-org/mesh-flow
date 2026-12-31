import { scriptedWriter } from '@mesh-flow/connector-test-support'
import { describe, expect, test } from 'vitest'
import { connect } from '../src/connection.mts'

/** Where a prompt made by core's `prompt` keeps its parts. */
const promptParts = Symbol.for('mesh-flow.prompt')

describe('a connection in a prompt', () => {
	test('names the GitLab and what each of its tools for reading is for', async () => {
		// Arrange
		const companyGitlab = connect({ url: 'https://gitlab.example.com' })
		const { writer, prompts } = scriptedWriter(['Found it.'])

		// Act
		await writer.loop`Do preliminary research in ${companyGitlab}.`

		// Assert
		expect(prompts).toEqual([
			'Do preliminary research in the GitLab at https://gitlab.example.com, where gitlabSearchRepositories finds projects, ' +
				"gitlabSearchCode searches their code and gitlabBrowse puts a project's code in the workspace to read.",
		])
	})

	test('hands the loop its tools for reading, and none that change something', () => {
		// Arrange
		const companyGitlab = connect({ url: 'https://gitlab.example.com' })

		// Act
		const parts: unknown = Reflect.get(companyGitlab, promptParts)

		// Assert
		expect(parts).toMatchObject({
			values: [companyGitlab.url, companyGitlab.searchRepositories, companyGitlab.searchCode, companyGitlab.browse],
		})
	})
})
