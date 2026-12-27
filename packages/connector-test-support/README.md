# @mesh-flow/connector-test-support

Helpers the connector packages' tests share (atlassian, github, gitlab). Private: it's never
published. It's a package of its own, apart from `@mesh-flow/test-support`, because it depends on
`@mesh-flow/core` and the gateway, whose own tests use `@mesh-flow/test-support`.

## A workflow run on a test gateway

`testGateway(tools, settings)` opens a gateway in a fresh directory with a connector's host tools and
its settings in the credential store. `runOnGateway(gateway, body, options)` runs `body` as a
workflow against it, answers its wakes right away and its `input` requests from `options.inputs`,
and stops the run when the test ends.

```ts
import { runOnGateway, testGateway } from '@mesh-flow/connector-test-support'

test('opens a pull request for the branch', async () => {
	// Arrange
	const gateway = await testGateway(githubHostTools(hostOptions), {
		[tokenCredential]: testToken,
	})

	// Act
	const run = await runOnGateway(gateway, async () => {
		const repository = await checkout({
			repository: repositoryName,
			branch,
		})
		await changeLogin(repository, 'SameSite=None\n')
		return openPullRequest(repository, sameSite)
	})

	// Assert
	await expect(run.result).resolves.toMatchObject({ number: firstPullRequest })
})
```

## An agent that writes from a script

`scriptedWriter(texts)` stands in for an agent that writes a pull request's or merge request's
text: each loop it runs succeeds with the next of `texts`.
