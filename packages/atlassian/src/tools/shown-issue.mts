import { z } from 'zod'

/**
 * What the run view's card shows of an issue: the few fields that tell what it is. The rest is one
 * click away in Jira.
 */
export const ShownIssue = z.object({
	key: z.string(),
	url: z.string(),
	type: z.string(),
	status: z.string(),
	summary: z.string(),
	assignee: z.string().nullable(),
	labels: z.array(z.string()),
})
export type ShownIssue = z.infer<typeof ShownIssue>
