import { gitTools } from '@mesh-flow/code-repository'
import { gitlabTerms } from '../merge-request/gitlab-terms.mts'
import { ProjectPath } from '../project-path.mts'
import { GitlabSiteUrl } from '../site.mts'

const shared = gitTools({ terms: gitlabTerms, repositoryTerm: 'project', repository: ProjectPath })

/** Clones a project on the host, on the GitLab `site` names, into a bundle for the sandbox. */
export const cloneRepository = { ...shared.cloneRepository, input: shared.cloneRepository.input.extend({ site: GitlabSiteUrl }) }

/** Pushes what the sandbox bundled to a project on the GitLab `site` names. */
export const pushBundle = { ...shared.pushBundle, input: shared.pushBundle.input.extend({ site: GitlabSiteUrl }) }
