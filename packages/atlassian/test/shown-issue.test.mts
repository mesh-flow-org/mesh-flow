import { describe, expect, test } from 'vitest'
import { getIssue, type IssueData } from '../src/tools/issue-tools.mts'
import { ShownIssue } from '../src/tools/shown-issue.mts'
import { webLink } from '../src/ui/web-link.mts'

const issue: IssueData = {
	key: 'PROJ-123',
	url: 'https://example.atlassian.net/browse/PROJ-123',
	summary: 'The dice roll a 7',
	type: 'Bug',
	status: 'In Progress',
	statusCategory: 'in-progress',
	priority: 'High',
	assignee: 'Ada',
	reporter: null,
	labels: ['dice'],
	components: [],
	parent: null,
	created: '2026-11-23T08:00:00.000Z',
	updated: '2026-11-23T08:00:00.000Z',
	description: 'x'.repeat(10_000),
	comments: [{ id: '1', author: 'Ada', created: '2026-11-23T08:00:00.000Z', body: 'Which die?' }],
	links: [],
	subtasks: [],
	attachments: [],
}

describe('what the run view shows of an issue', () => {
	test('is titled by what was read', () => {
		// Act
		const title = getIssue.describe({ key: issue.key })

		// Assert
		expect(title).toBe('Read PROJ-123 from Jira')
	})

	test("is the card's fields, without the story, as the card takes them", () => {
		// Act
		const shown = getIssue.display({ key: issue.key }, issue)

		// Assert
		expect(ShownIssue.strict().parse(shown)).toEqual({
			key: 'PROJ-123',
			url: 'https://example.atlassian.net/browse/PROJ-123',
			type: 'Bug',
			status: 'In Progress',
			statusCategory: 'in-progress',
			priority: 'High',
			summary: 'The dice roll a 7',
			assignee: 'Ada',
			labels: ['dice'],
		})
	})
})

describe('webLink', () => {
	test.each([
		{ url: 'https://example.atlassian.net/browse/PROJ-123', link: 'https://example.atlassian.net/browse/PROJ-123' },
		{ url: 'javascript:alert(1)', link: undefined },
		{ url: 'http://jira.example.com/browse/PROJ-123', link: undefined },
		{ url: 'PROJ-123', link: undefined },
	])('links $url to $link', ({ url, link }) => {
		// Act
		const linked = webLink(url)

		// Assert
		expect(linked).toBe(link)
	})
})
