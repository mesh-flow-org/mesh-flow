import { describe, expect, test } from 'vitest'
import { issueData } from '../src/host/jira/issue-data.mts'
import { RawIssue } from '../src/host/jira/raw-issue.mts'

describe("the group an issue's status is in", () => {
	test.each([
		{ statusCategory: { key: 'new' }, group: 'to-do' },
		{ statusCategory: { key: 'indeterminate' }, group: 'in-progress' },
		{ statusCategory: { key: 'done' }, group: 'done' },
		// Jira's own key for a status without a group.
		{ statusCategory: { key: 'undefined' }, group: null },
		{ statusCategory: undefined, group: null },
	])('is $group for $statusCategory.key, whatever the status is called', ({ statusCategory, group }) => {
		// Arrange
		const raw = RawIssue.parse({
			key: 'PROJ-1',
			fields: {
				status: {
					name: 'Cooking',
					statusCategory,
				},
			},
		})

		// Act
		const data = issueData(raw, 'https://example.atlassian.net', { attachments: [], people: new Map() })

		// Assert
		expect([data.status, data.statusCategory]).toEqual(['Cooking', group])
	})
})
