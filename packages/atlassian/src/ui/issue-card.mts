import type { ToolViewOptions } from '@mesh-flow/ui/connector'
import { component } from '@rooted/components'
import type { ShownIssue } from '../tools/shown-issue.mts'
import { webLink } from './web-link.mts'

/**
 * A Jira issue as a card, which as a whole opens the issue in Jira, in a new tab. What it shows came
 * from the sandbox, so it's set as text, and an address that isn't `https:` gets no link.
 */
export const IssueCard = component<ToolViewOptions<ShownIssue>>({
	name: 'atlassian-issue-card',
	onMount({ append, element, options }) {
		const { key, url, type, status, summary, assignee, labels } = options.display

		const text = (classes: string, textContent: string) =>
			element('span', {
				classes,
				textContent,
			})

		const children = [
			text('issue-facts', `${key} · ${type} · ${status}`),
			text('issue-summary', summary),
			text('issue-assignee', assignee === null ? 'Unassigned' : `Assigned to ${assignee}`),
			...labels.map((label) => text('issue-label', label)),
		]
		const href = webLink(url)
		if (href === undefined) {
			append(
				element('div', {
					classes: 'atlassian-issue-card',
					children,
				}),
			)
			return
		}
		append(
			element('a', {
				classes: 'atlassian-issue-card',
				href,
				target: '_blank',
				rel: 'noopener noreferrer',
				children,
			}),
		)
	},
})
