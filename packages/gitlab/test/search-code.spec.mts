import { runOnGateway } from '@mesh-flow/connector-test-support'
import { neverSettles, settlesWithin } from '@mesh-flow/test-support'
import { describe, expect, test } from 'vitest'
import { connectedGitlab, projectPath, promptly } from './support/connected-gitlab.mts'

/** A second project, whose code the search across projects finds too. */
const contractsPath = 'team/contracts'

describe('searchCode', () => {
	test('lists the lines of one project that hold the words, on any GitLab', async () => {
		// Arrange
		const { gitlab, api, gateway } = await connectedGitlab()
		api.project(projectPath).files.set('src/orders.cs', 'class Orders\n{\n\tvoid Publish(OrderPlaced placed) {}\n}')

		// Act
		const run = await runOnGateway(gateway, () => gitlab.searchCode({ query: 'OrderPlaced', repository: projectPath }))
		const found = await run.result

		// Assert
		expect(found).toEqual({
			searched: true,
			matches: [{ repository: projectPath, path: 'src/orders.cs', startLine: 3, text: '\tvoid Publish(OrderPlaced placed) {}' }],
			more: false,
		})
	})

	test('searches every project on a GitLab with advanced search, naming the project of each line', async () => {
		// Arrange
		const { gitlab, api, gateway } = await connectedGitlab()
		api.advancedSearch = true
		api.project(projectPath).files.set('src/orders.cs', 'Publish(new OrderPlaced())')
		api.project(contractsPath).files.set('events/order-placed.json', '{ "name": "OrderPlaced" }')

		// Act
		const run = await runOnGateway(gateway, () => gitlab.searchCode({ query: 'orderplaced' }))
		const found = await run.result

		// Assert
		expect(found.searched && found.matches.map((match) => [match.repository, match.path])).toEqual([
			[projectPath, 'src/orders.cs'],
			[contractsPath, 'events/order-placed.json'],
		])
	})

	test('says why it did not search across projects on a GitLab without advanced search, instead of failing the loop', async () => {
		// Arrange
		const { gitlab, gateway } = await connectedGitlab()

		// Act
		const run = await runOnGateway(gateway, () => gitlab.searchCode({ query: 'OrderPlaced' }))
		const found = await run.result

		// Assert
		expect(found).toMatchObject({
			searched: false,
			reason: expect.stringContaining(`The GitLab at ${gitlab.url} only searches code in one project at a time`) as unknown,
		})
	})

	test('says the project is not there, so the agent can look for its path', async () => {
		// Arrange
		const { gitlab, gateway } = await connectedGitlab()

		// Act
		const run = await runOnGateway(gateway, () => gitlab.searchCode({ query: 'OrderPlaced', repository: 'team/missing' }))
		const found = await run.result

		// Assert
		expect(found).toMatchObject({ searched: false, reason: expect.stringContaining('has no project team/missing') as unknown })
	})

	test("says the token can't read the code of a project it can see", async () => {
		// Arrange
		const { gitlab, api, gateway } = await connectedGitlab()
		api.project(projectPath, { codeHidden: true })

		// Act
		const run = await runOnGateway(gateway, () => gitlab.searchCode({ query: 'OrderPlaced', repository: projectPath }))

		// Assert
		await expect(run.result).resolves.toMatchObject({
			searched: false,
			reason: expect.stringContaining(`The token can't read the code of ${projectPath}`) as unknown,
		})
	})

	test('fails with what GitLab said when it turns down the search itself, not that it lacks the search across projects', async () => {
		// Arrange
		const { gitlab, api, gateway } = await connectedGitlab()
		api.advancedSearch = true

		// Act
		const run = await runOnGateway(gateway, () => gitlab.searchCode({ query: 'x'.repeat(100) }))

		// Assert
		await expect(run.result).rejects.toThrow('search is too long')
	})

	test("fails with what GitLab said when a found project can't be looked up, not that it lacks the search across projects", async () => {
		// Arrange
		const { gitlab, api, gateway } = await connectedGitlab()
		api.advancedSearch = true
		const contracts = api.project(contractsPath)
		contracts.files.set('events/order-placed.json', '{ "name": "OrderPlaced" }')
		api.hiddenProjects.add(contracts.id)

		// Act
		const run = await runOnGateway(gateway, () => gitlab.searchCode({ query: 'OrderPlaced' }))

		// Assert
		await expect(run.result).rejects.toThrow('403 Forbidden')
	})

	test('settles promptly when the run stops while GitLab never answers', async () => {
		// Arrange
		const { gitlab, api, gateway } = await connectedGitlab()
		const { promise: stalled, resolve } = Promise.withResolvers<undefined>()
		api.hold = (method, requestPath) => {
			if (method !== 'GET' || !requestPath.endsWith('/search')) return undefined
			resolve(undefined)
			return neverSettles()
		}

		// Act
		const run = await runOnGateway(gateway, () => gitlab.searchCode({ query: 'OrderPlaced', repository: projectPath }))
		await stalled
		run.controller.abort(new Error('The run stopped.'))

		// Assert
		await settlesWithin(run.outcome, promptly)
	})
})
