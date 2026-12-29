import { z } from 'zod'

/**
 * Which of Jira's three groups a status is in, whatever a site calls the status itself: Jira picks
 * the status's colour by it.
 */
export const StatusCategory = z.enum(['to-do', 'in-progress', 'done'])
export type StatusCategory = z.infer<typeof StatusCategory>

/**
 * What the run view's card shows of an issue: the few fields that tell what it is. The rest is one
 * click away in Jira.
 */
export const ShownIssue = z.object({
	key: z.string(),
	url: z.string(),
	type: z.string(),
	status: z.string(),
	statusCategory: StatusCategory.nullable(),
	priority: z.string().nullable(),
	summary: z.string(),
	assignee: z.string().nullable(),
	labels: z.array(z.string()),
})
export type ShownIssue = z.infer<typeof ShownIssue>
