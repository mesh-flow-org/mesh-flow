/**
 * The GitLab the team's repositories are on. Its URL is config, written down here, not a setting:
 * the app's build lists it, and the runs reach this GitLab and no other. With a client ID, the user
 * signs in to it when a run first needs it, or up front with
 * `mesh-flow login gitlab https://gitlab.example.com`. A workflow that also works on gitlab.com uses
 * `gitlab.public` next to it.
 */
import { gitlab } from '@mesh-flow/gitlab'

export const companyGitlab = gitlab.connect({
	url: 'https://gitlab.example.com',
	// The application ID of an OAuth application you register on your GitLab yourself (Settings >
	// Applications): not confidential, with the `api` scope and the device authorization grant.
	// Leave it out to set a token for the GitLab instead.
	clientId: '2b1c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6',
})
