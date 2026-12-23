import { codeArtifact } from '@mesh-flow/aws'

/**
 * The team's private NuGet and npm packages, which the `develop` workflow sets as a NuGet source
 * with `dotnet.configureSources`, beside any repository's own `nuget.config` that names them.
 * Placeholder values: name the team's own domain, account, region and repository here.
 */
export const awsCodeArtifacts = codeArtifact({
	domain: 'example',
	owner: '123456789012',
	region: 'eu-west-1',
	repository: 'packages',
})
