import { z } from 'zod'

/** A segment of a project's path as GitLab takes one, and never `.` or `..`, which would leave the clones' directory on the host. */
const segmentPattern = /^(?!\.\.?$)[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}$/

/**
 * A project as GitLab names it: its path with its group and subgroups, such as `team/backend/api`.
 * A zod schema, for a workflow parameter or a plan's field, that turns down a bare name, a URL and
 * a path that ends in `.git`.
 *
 * @example
 * ```ts
 * import { JiraIssueParameters } from '@mesh-flow/atlassian'
 * import { succeed, workflow } from '@mesh-flow/core'
 * import { gitlab } from '@mesh-flow/gitlab'
 * import { developer } from '../agents.mts'
 * import { companyGitlab } from '../artifactories/gitlab-hosts.mts'
 *
 * export const fix = workflow('fix', { repository: gitlab.ProjectPath, ...JiraIssueParameters }, async ({ parameters }) => {
 * 	const repository = await companyGitlab.checkout({
 * 		repository: parameters.repository,
 * 		branch: `fix/${parameters.key.toLowerCase()}`,
 * 	})
 * 	await developer.loop`Fix ${parameters.key} in ${repository}, then ${succeed()}.`
 * })
 * ```
 */
export const ProjectPath = z.string().refine(
	(full) => {
		const segments = full.split('/')
		return segments.length >= 2 && segments.every((segment) => segmentPattern.test(segment) && !segment.endsWith('.git'))
	},
	{ message: 'Use the path of the project with its group, such as team/api, as on GitLab.' },
)
export type ProjectPath = z.infer<typeof ProjectPath>

/** Whether two paths name the same project: GitLab ignores case in them. */
export function sameProjectPath(one: string, other: string): boolean {
	return one.toLowerCase() === other.toLowerCase()
}

/**
 * What a checkout's `origin` is set to: the site's key and the project's path. The sandbox never
 * fetches from it, since clones and pushes go through the host, so it names the project rather than
 * a URL, and a checkout of a project on another GitLab is never taken for this one.
 */
export function gitlabRemoteName(siteKey: string, project: ProjectPath): string {
	// GitLab ignores case in paths: a checkout of `Team/Api` is one of `team/api`.
	return `gitlab:${siteKey}/${project.toLowerCase()}`
}
