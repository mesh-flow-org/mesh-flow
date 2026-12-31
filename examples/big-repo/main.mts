/**
 * The entry file, which `main` in package.json names: the sandbox the app's runs get, the model
 * providers its agents run on, and everything that can start a run. A workflow says what it does
 * and what it starts with; this file says how it gets started and where it runs.
 *
 * The sandbox is the image built from the Dockerfile next to this file, which the engine builds
 * when the app is deployed, reaching only Debian's packages, the .NET SDK's downloads and the npm
 * registry while it builds. A run's sandbox reaches nuget.org and the team's CodeArtifact
 * repository, so restores work, and nothing else: Jira, Confluence, GitLab and AWS are only spoken
 * to from the host, through the gateway.
 */
import { jira } from '@mesh-flow/atlassian/hooks'
import { allowDebian, defineMeshFlow, dockerfile, githubCopilot, openAiCompatible, userTrigger } from '@mesh-flow/core'
import { allowDotnetInstall, nugetOrg } from '@mesh-flow/toolchain-dotnet'
import { allowNpm } from '@mesh-flow/toolchain-node'
import { awsCodeArtifacts } from './artifactories/aws-codeartifact.mts'
import { companyAtlassian } from './sites/atlassian/hosts.mts'
import { develop } from './workflows/develop.mts'

/** The Jira label that starts a run for a story. */
const startLabel = 'ai-develop'

/** The webhooks of the team's Jira, the one its workflows connect to. */
const jiraHooks = jira.connect({
	url: companyAtlassian.jira.url,
})

export default defineMeshFlow({
	sandbox: dockerfile({
		path: './Dockerfile',
		memoryMb: 4096,
		registries: [nugetOrg, awsCodeArtifacts],
		build: {
			// The Dockerfile installs ICU with apt-get and the .NET SDK with dotnet-install.sh, and may
			// install a global npm tool, such as one a repository's scripts need.
			network: [allowDebian, allowDotnetInstall, allowNpm],
		},
	}),
	// The agents run on the team's LiteLLM proxy first, which lists its own models, then on GitHub
	// Copilot, once the gateway can exchange a GitHub sign-in for its token (#65). Each user sets
	// the keys they have: `mesh-flow provider key team-litellm`.
	modelProviders: [
		openAiCompatible({
			name: 'team-litellm',
			baseUrl: 'https://litellm.example.com/v1',
		}),
		githubCopilot,
	],
	workflows: [
		// A button in the UI, with the story's key as its form.
		userTrigger(develop),
		// A Jira webhook: labelling a story with the start label starts a run for it.
		jiraHooks.onIssueLabeled(develop, startLabel),
	],
})
