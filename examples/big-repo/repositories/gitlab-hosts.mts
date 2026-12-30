/**
 * The GitLab the team's repositories are on. Its URL is config, written down here, not a setting:
 * the app's build lists it, so `mesh-flow deploy` and the UI ask for its token, and the runs reach
 * this GitLab and no other. A workflow that also works on gitlab.com uses `gitlab.public` next to it.
 */
import { gitlab } from '@mesh-flow/gitlab'

export const companyGitlab = gitlab.connect({ url: 'https://gitlab.example.com' })
